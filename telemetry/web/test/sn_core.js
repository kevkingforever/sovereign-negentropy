/* Stage timing core. A JavaScript port of the Python engine (telemetry/pipeline.py v0.3) plus the
   CSV adapter steps (telemetry/adapters/csv_adapter.py). MIT licence.
   Runs in a browser tab or in Node. No network access, no dependencies. */
(function (root) {
  "use strict";

  var STAGE_NAMES = ["authentication", "routing_transit", "clearing_wait", "settlement_confirmation"];
  var LAST_CODE = 4;
  var REASONS = ["unknown_transaction", "skipped_or_repeated_stage", "time_backwards", "duplicate_start",
    "replayed_transaction", "nonfinite_timestamp", "invalid_code", "invalid_retries"];

  /* ---------------------------------------------------------------- bins */
  function LogBins(lo, hi, perDecade) {
    this.lo = lo === undefined ? 1e-3 : lo;
    this.hi = hi === undefined ? 1e3 : hi;
    this.perDecade = perDecade === undefined ? 40 : perDecade;
    this.n = Math.max(1, Math.round(Math.log10(this.hi / this.lo) * this.perDecade));
    this.k = this.perDecade / Math.log(10.0);
  }
  LogBins.prototype.index = function (x) {
    if (x <= this.lo) return 0;
    if (x >= this.hi) return this.n - 1;
    var i = Math.trunc(Math.log(x / this.lo) * this.k);
    return i < this.n ? i : this.n - 1;
  };
  LogBins.prototype.centre = function (i) {
    return this.lo * Math.pow(10.0, (i + 0.5) / this.perDecade);
  };

  /* Python float floor division, so window ids match the Python engine exactly. */
  function floorDiv(a, b) {
    var mod = a % b;
    var div = (a - mod) / b;
    if (mod !== 0) {
      if ((b < 0) !== (mod < 0)) { mod += b; div -= 1.0; }
    }
    var fd;
    if (div !== 0) {
      fd = Math.floor(div);
      if (div - fd > 0.5) fd += 1.0;
    } else {
      fd = 0;
    }
    return fd;
  }

  function Win(nBins) {
    this.hist = [];
    for (var s = 0; s <= LAST_CODE; s++) this.hist.push(new Float64Array(nBins));
    this.stageTime = new Float64Array(LAST_CODE);
    this.stageN = new Float64Array(LAST_CODE);
    this.under = new Float64Array(LAST_CODE + 1);
    this.over = new Float64Array(LAST_CODE + 1);
    this.nCompleted = 0;
    this.retries = 0;
    this.failures = 0;
    this.unresolved = 0;
  }

  function entropyNats(weights) {
    var total = 0.0, i;
    for (i = 0; i < weights.length; i++) total += weights[i];
    if (total <= 0.0) return 0.0;
    var h = 0.0;
    for (i = 0; i < weights.length; i++) {
      var w = weights[i];
      if (w > 0.0) {
        var p = w / total;
        h += p * Math.log(1.0 / p);
      }
    }
    return h;
  }

  /* ---------------------------------------------------------------- pipeline */
  function Pipeline(opts) {
    opts = opts || {};
    this.windowS = opts.windowS === undefined ? 10.0 : opts.windowS;
    this.kMin = opts.kMin === undefined ? 50 : opts.kMin;
    this.expireAfterS = opts.expireAfterS === undefined ? 86400.0 : opts.expireAfterS;
    this.retainWindows = opts.retainWindows === undefined ? 8640 : opts.retainWindows;
    this.dedupCapacity = opts.dedupCapacity === undefined ? 100000 : opts.dedupCapacity;
    if (!(Number.isFinite(this.windowS) && this.windowS > 0)) throw new Error("window must be a finite positive number");
    if (!(Number.isInteger(this.kMin) && this.kMin >= 1)) throw new Error("minimum group size must be an integer of at least 1");
    this.bins = new LogBins();
    this.open = new Map();
    this.recent = new Map();
    this.windows = new Map();
    this.maxTs = -Infinity;
    this.maxWindow = null;
    this.eventsSeen = 0;
    this.anomalies = 0;
    this.reasons = {};
    for (var i = 0; i < REASONS.length; i++) this.reasons[REASONS[i]] = 0;
    this.unresolvedTotal = 0;
  }
  Pipeline.prototype._reject = function (reason) { this.anomalies++; this.reasons[reason]++; };
  Pipeline.prototype._window = function (ts) {
    var w = floorDiv(ts, this.windowS);
    var win = this.windows.get(w);
    if (win === undefined) {
      win = new Win(this.bins.n);
      this.windows.set(w, win);
      if (this.maxWindow === null || w > this.maxWindow) {
        this.maxWindow = w;
        this._evict();
      }
    }
    return win;
  };
  Pipeline.prototype._evict = function () {
    var cutoff = this.maxWindow - this.retainWindows;
    var old = [];
    this.windows.forEach(function (_v, k) { if (k <= cutoff) old.push(k); });
    for (var i = 0; i < old.length; i++) this.windows.delete(old[i]);
  };
  Pipeline.prototype._expire = function () {
    var horizon = this.maxTs - this.expireAfterS;
    var open = this.open;
    while (open.size) {
      var first = open.entries().next().value;
      var id = first[0], st = first[1];
      if (st[1] >= horizon) break;
      open.delete(id);
      this.unresolvedTotal++;
      this._window(st[2]).unresolved++;
    }
  };
  Pipeline.prototype._advance = function (ts) { if (ts > this.maxTs) this.maxTs = ts; };
  Pipeline.prototype.flush = function () { this._expire(); };
  Pipeline.prototype.process = function (txId, code, ts, retries, failed) {
    retries = retries === undefined ? 0 : retries;
    this.eventsSeen++;
    if (!Number.isInteger(code) || code < 0 || code > LAST_CODE) return this._reject("invalid_code");
    if (typeof ts !== "number" || !Number.isFinite(ts)) return this._reject("nonfinite_timestamp");
    if (!Number.isInteger(retries) || retries < 0) return this._reject("invalid_retries");
    if (code === 0) {
      if (this.open.has(txId)) return this._reject("duplicate_start");
      if (this.recent.has(txId)) return this._reject("replayed_transaction");
      this._advance(ts);
      this.open.set(txId, [0, ts, ts]);
      this._expire();
      return;
    }
    var st = this.open.get(txId);
    if (st === undefined || code !== st[0] + 1) {
      return this._reject(st === undefined ? "unknown_transaction" : "skipped_or_repeated_stage");
    }
    var d = ts - st[1];
    if (d < 0.0) return this._reject("time_backwards");
    this._advance(ts);
    var win = this._window(ts);
    var stage = code - 1;
    var lo = this.bins.lo, hi = this.bins.hi;
    win.hist[stage][this.bins.index(d)] += 1;
    win.stageN[stage] += 1;
    if (d <= lo) win.under[stage] += 1;
    else if (d >= hi) win.over[stage] += 1;
    win.stageTime[stage] += d;
    win.retries += retries;
    if (failed) win.failures += 1;
    if (code === LAST_CODE) {
      var e2e = ts - st[2];
      win.hist[LAST_CODE][this.bins.index(e2e)] += 1;
      if (e2e <= lo) win.under[LAST_CODE] += 1;
      else if (e2e >= hi) win.over[LAST_CODE] += 1;
      win.nCompleted += 1;
      this.open.delete(txId);
      if (this.dedupCapacity) {
        this.recent.set(txId, null);
        if (this.recent.size > this.dedupCapacity) {
          this.recent.delete(this.recent.keys().next().value);
        }
      }
    } else {
      st[0] = code;
      st[1] = ts;
      this.open.delete(txId);   // keep the open table ordered by last activity
      this.open.set(txId, st);
    }
  };
  Pipeline.prototype.windowIds = function () {
    var ids = Array.from(this.windows.keys());
    ids.sort(function (a, b) { return a - b; });
    return ids;
  };
  Pipeline.prototype._quantile = function (hist, q, under, over) {
    var n = 0, i;
    for (i = 0; i < hist.length; i++) n += hist[i];
    if (n === 0) return [null, null];
    var target = q * n, cum = 0, idx = hist.length - 1;
    for (i = 0; i < hist.length; i++) {
      cum += hist[i];
      if (cum >= target) { idx = i; break; }
    }
    var bound = null;
    if (idx === hist.length - 1 && over > 0) bound = "lower";
    else if (idx === 0 && under > 0) bound = "upper";
    return [this.bins.centre(idx), bound];
  };
  Pipeline.prototype._cell = function (win, idx, n) {
    if (n < this.kMin) return { suppressed: true };
    var cell = { n: n };
    var qs = [["p50", 0.5], ["p90", 0.9], ["p99", 0.99]];
    for (var j = 0; j < qs.length; j++) {
      var r = this._quantile(win.hist[idx], qs[j][1], win.under[idx], win.over[idx]);
      cell[qs[j][0]] = r[0];
      if (r[1]) cell[qs[j][0] + "_bound"] = r[1];
    }
    cell.underflow = win.under[idx];
    cell.overflow = win.over[idx];
    return cell;
  };
  Pipeline.prototype._reportWindow = function (win, start) {
    var n = win.nCompleted;
    if (n < this.kMin) return { window_start: start, suppressed: true };
    var out = { window_start: start, suppressed: false, completed: n };
    for (var i = 0; i < STAGE_NAMES.length; i++) out[STAGE_NAMES[i]] = this._cell(win, i, win.stageN[i]);
    out.end_to_end = this._cell(win, LAST_CODE, n);
    out.retries = win.retries;
    out.failures = win.failures;
    out.unresolved = win.unresolved;
    out.H_L = entropyNats(win.hist[LAST_CODE]);
    out.H_exit = entropyNats(win.stageTime);
    return out;
  };
  Pipeline.prototype.report = function (id) { return this._reportWindow(this.windows.get(id), id * this.windowS); };
  Pipeline.prototype.pooled = function () {
    var ids = this.windowIds();
    var m = new Win(this.bins.n);
    for (var a = 0; a < ids.length; a++) {
      var src = this.windows.get(ids[a]), s, i;
      for (s = 0; s <= LAST_CODE; s++) {
        var hs = src.hist[s], hm = m.hist[s];
        for (i = 0; i < hs.length; i++) if (hs[i]) hm[i] += hs[i];
        m.under[s] += src.under[s];
        m.over[s] += src.over[s];
      }
      for (s = 0; s < LAST_CODE; s++) { m.stageTime[s] += src.stageTime[s]; m.stageN[s] += src.stageN[s]; }
      m.nCompleted += src.nCompleted;
      m.retries += src.retries;
      m.failures += src.failures;
      m.unresolved += src.unresolved;
    }
    return this._reportWindow(m, null);
  };

  /* ---------------------------------------------------------------- SHA 256 and HMAC */
  var K256 = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
  var W256 = new Uint32Array(64);

  function sha256(msg) {
    var len = msg.length;
    var padded = new Uint8Array(((len + 9 + 63) >> 6) << 6);
    padded.set(msg);
    padded[len] = 0x80;
    var bits = len * 8;
    var dv = new DataView(padded.buffer);
    dv.setUint32(padded.length - 8, Math.floor(bits / 4294967296), false);
    dv.setUint32(padded.length - 4, bits >>> 0, false);
    var h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a,
        h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    for (var off = 0; off < padded.length; off += 64) {
      var t;
      for (t = 0; t < 16; t++) W256[t] = dv.getUint32(off + t * 4, false);
      for (t = 16; t < 64; t++) {
        var x = W256[t - 15], y = W256[t - 2];
        var s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
        var s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
        W256[t] = (W256[t - 16] + s0 + W256[t - 7] + s1) >>> 0;
      }
      var a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (t = 0; t < 64; t++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var ch = (e & f) ^ (~e & g);
        var t1 = (h + S1 + ch + K256[t] + W256[t]) >>> 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var mj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + mj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    var out = new Uint8Array(32), odv = new DataView(out.buffer);
    [h0, h1, h2, h3, h4, h5, h6, h7].forEach(function (v, i) { odv.setUint32(i * 4, v, false); });
    return out;
  }

  function hmacSha256Hex(keyBytes, msgBytes) {
    var key = keyBytes.length > 64 ? sha256(keyBytes) : keyBytes;
    var ipad = new Uint8Array(64), opad = new Uint8Array(64), i;
    for (i = 0; i < 64; i++) {
      var kb = i < key.length ? key[i] : 0;
      ipad[i] = kb ^ 0x36;
      opad[i] = kb ^ 0x5c;
    }
    var inner = new Uint8Array(64 + msgBytes.length);
    inner.set(ipad); inner.set(msgBytes, 64);
    var ih = sha256(inner);
    var outer = new Uint8Array(96);
    outer.set(opad); outer.set(ih, 64);
    var res = sha256(outer), hex = "";
    for (i = 0; i < 32; i++) hex += (res[i] < 16 ? "0" : "") + res[i].toString(16);
    return hex;
  }

  /* ---------------------------------------------------------------- CSV */
  function detectDelimiter(firstLine) {
    var best = ",", bestN = -1, cands = [",", ";", "\t", "|"];
    for (var i = 0; i < cands.length; i++) {
      var n = firstLine.split(cands[i]).length - 1;
      if (n > bestN) { best = cands[i]; bestN = n; }
    }
    return best;
  }

  /* Returns {header: [...], rows: [[...], ...]}. Handles quoted fields and quoted newlines. */
  function parseCSV(text, maxRows) {
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    var nl = text.indexOf("\n");
    var delim = detectDelimiter(nl === -1 ? text : text.slice(0, nl));
    var rows = [];
    var limit = maxRows === undefined ? Infinity : maxRows + 1;
    if (text.indexOf('"') === -1) {
      var pos = 0, n = text.length;
      while (pos < n && rows.length < limit) {
        var end = text.indexOf("\n", pos);
        if (end === -1) end = n;
        var line = text.slice(pos, end);
        if (line.charCodeAt(line.length - 1) === 13) line = line.slice(0, -1);
        pos = end + 1;
        if (line === "") continue;
        rows.push(line.split(delim));
      }
    } else {
      var field = "", row = [], inQ = false, i = 0, L = text.length;
      while (i < L && rows.length < limit) {
        var ch = text[i];
        if (inQ) {
          if (ch === '"') {
            if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false;
          } else field += ch;
        } else if (ch === '"') inQ = true;
        else if (ch === delim) { row.push(field); field = ""; }
        else if (ch === "\n") {
          row.push(field); field = "";
          if (!(row.length === 1 && row[0] === "")) rows.push(row);
          row = [];
        } else if (ch !== "\r") field += ch;
        i++;
      }
      if (field !== "" || row.length) { row.push(field); rows.push(row); }
    }
    var header = (rows.shift() || []).map(function (h) { return h.trim(); });
    return { header: header, rows: rows, delimiter: delim };
  }

  /* ---------------------------------------------------------------- timestamps */
  var TZ_RE = /(Z|[+-]\d{2}(:?\d{2})?)$/i;
  function parseTs(value, fmt) {
    if (fmt === "epoch_seconds") return value.trim() === "" ? NaN : Number(value);
    if (fmt === "epoch_ms") return value.trim() === "" ? NaN : Number(value) / 1000.0;
    var v = value.trim();
    if (v === "") return NaN;
    if (/^\d{4}-\d{2}-\d{2} /.test(v)) v = v.replace(" ", "T");
    if (!TZ_RE.test(v)) v += "Z";
    var ms = Date.parse(v);
    return ms / 1000.0;
  }
  function guessTimestampFormat(sample) {
    if (sample === undefined || sample === null) return "iso8601";
    var s = String(sample).trim();
    if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s) > 1e11 ? "epoch_ms" : "epoch_seconds";
    return "iso8601";
  }

  /* ---------------------------------------------------------------- mapping guesses */
  function guessColumns(header) {
    function find(res) {
      for (var r = 0; r < res.length; r++) {
        for (var i = 0; i < header.length; i++) if (res[r].test(header[i])) return header[i];
      }
      return "";
    }
    return {
      tx_id: find([/^(tx|txn|transaction)[ _]?(id|ref|reference)$/i, /(transaction|txn|tx).*(id|ref)/i, /^(id|reference|ref)$/i]),
      event: find([/^(event|stage|status|step)[ _]?(name|type|code)?$/i, /(event|stage|status|step)/i]),
      timestamp: find([/^(event[ _]?)?(time|timestamp|ts|datetime)$/i, /(time|timestamp|date)/i]),
      retries: find([/retr(y|ies)/i, /attempt/i]),
      failed: find([/fail/i, /error/i])
    };
  }
  function guessEventCode(name) {
    var s = String(name).toLowerCase();
    if (/(settle|complete|final|credited|success|paid)/.test(s)) return 4;
    if (/(clear)/.test(s)) return 3;
    if (/(rout|forward|sent|partner|switch)/.test(s)) return 2;
    if (/(auth|verif|validat|approv|pin)/.test(s)) return 1;
    if (/(receiv|init|start|creat|request|submit|new)/.test(s)) return 0;
    return null;
  }

  /* ---------------------------------------------------------------- adapter */
  var encoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;
  function utf8(s) {
    if (encoder) return encoder.encode(s);
    return Uint8Array.from(Buffer.from(s, "utf8"));
  }

  /* mapping: {columns:{tx_id,event,timestamp,retries,failed}, events:{name:code}, timestamp_format}
     Returns {events:[[ts,code,hashedId,retries,failed],...], stats} */
  function buildEvents(parsed, mapping, salt) {
    var header = parsed.header, rows = parsed.rows;
    var cols = mapping.columns, codes = mapping.events, fmt = mapping.timestamp_format || "iso8601";
    var idx = {};
    ["tx_id", "event", "timestamp", "retries", "failed"].forEach(function (k) {
      idx[k] = cols[k] ? header.indexOf(cols[k]) : -1;
    });
    if (idx.tx_id < 0 || idx.event < 0 || idx.timestamp < 0) throw new Error("Choose the transaction id, event and time columns.");
    var saltBytes = utf8(salt);
    var cache = new Map();
    var stats = { rows_read: 0, unmapped_event_rows: 0, unmapped_event_names: {}, bad_timestamp_rows: 0, missing_id_rows: 0 };
    var events = [];
    for (var r = 0; r < rows.length; r++) {
      var row = rows[r];
      stats.rows_read++;
      var name = (row[idx.event] === undefined ? "" : row[idx.event]).trim();
      var code = Object.prototype.hasOwnProperty.call(codes, name) ? codes[name] : undefined;
      if (code === undefined || code === null) {
        stats.unmapped_event_rows++;
        stats.unmapped_event_names[name] = (stats.unmapped_event_names[name] || 0) + 1;
        continue;
      }
      var ts = parseTs(row[idx.timestamp] === undefined ? "" : row[idx.timestamp], fmt);
      if (!Number.isFinite(ts)) { stats.bad_timestamp_rows++; continue; }
      var raw = row[idx.tx_id];
      if (raw === undefined || raw === "") { stats.missing_id_rows++; continue; }
      var tx = cache.get(raw);
      if (tx === undefined) { tx = hmacSha256Hex(saltBytes, utf8(raw)); cache.set(raw, tx); }
      var retries = 0;
      if (idx.retries >= 0 && row[idx.retries] !== undefined && row[idx.retries] !== "") {
        var rv = row[idx.retries].trim();
        retries = /^-?\d+$/.test(rv) ? parseInt(rv, 10) : -1;
      }
      var failed = false;
      if (idx.failed >= 0 && row[idx.failed] !== undefined) {
        failed = ["1", "true", "yes", "y"].indexOf(row[idx.failed].trim().toLowerCase()) !== -1;
      }
      events.push([ts, code, tx, retries, failed]);
    }
    events.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    return { events: events, stats: stats };
  }

  function runEvents(events, windowS, kMin, extraStats) {
    var pipe = new Pipeline({ windowS: windowS, kMin: kMin });
    for (var i = 0; i < events.length; i++) {
      var e = events[i];
      pipe.process(e[2], e[1], e[0], e[3], e[4]);
    }
    pipe.flush();
    var ids = pipe.windowIds();
    var windows = ids.map(function (id) { return pipe.report(id); });
    var reasons = {};
    REASONS.forEach(function (k) { if (pipe.reasons[k]) reasons[k] = pipe.reasons[k]; });
    var dq = {};
    var k;
    for (k in (extraStats || {})) dq[k] = extraStats[k];
    dq.events_fed_to_engine = events.length;
    dq.events_rejected_by_engine = pipe.anomalies;
    dq.rejection_reasons = reasons;
    dq.unresolved_transactions = pipe.unresolvedTotal;
    dq.open_at_end = pipe.open.size;
    return {
      engine_version: "0.3",
      window_seconds: windowS,
      k_min: kMin,
      data_quality: dq,
      pooled: pipe.pooled(),
      windows: windows
    };
  }

  /* ---------------------------------------------------------------- synthetic demo data */
  var MEDIANS = [0.05, 0.20, 0.80, 0.15];
  var SIGMAS = [0.40, 0.50, 0.70, 0.40];
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function makeDemoCSV(nTx, seed) {
    var rnd = mulberry32(seed === undefined ? 7 : seed);
    function normal() {
      var u = 0, v = 0;
      while (u === 0) u = rnd();
      v = rnd();
      return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
    }
    function logn(s) { return Math.exp(Math.log(MEDIANS[s]) + SIGMAS[s] * normal()); }
    var NAMES = ["TXN_RECEIVED", "AUTH_OK", "ROUTED_TO_PARTNER", "CLEARING_CONFIRMED", "SETTLEMENT_CONFIRMED"];
    var start = 1764000000.0, lines = ["transaction_ref,event_name,event_time,retry_count,is_failed"];
    var rows = [];
    for (var i = 0; i < nTx; i++) {
      var t = start + i * 0.05, id = "ACC-" + ("00000000" + i).slice(-8);
      rows.push([id, NAMES[0], t, 0, 0]);
      for (var s = 0; s < 4; s++) {
        var d = logn(s), retries = 0;
        while (rnd() < 0.05 && retries < 3) { retries++; d += logn(s); }
        t += d;
        rows.push([id, NAMES[s + 1], t, retries, (s === 3 && rnd() < 0.01) ? 1 : 0]);
      }
    }
    for (var j = rows.length - 1; j > 0; j--) {   // shuffle: a real export is not neatly ordered
      var k = Math.floor(rnd() * (j + 1)), tmp = rows[j]; rows[j] = rows[k]; rows[k] = tmp;
    }
    for (var m = 0; m < rows.length; m++) {
      var r = rows[m];
      lines.push(r[0] + "," + r[1] + "," + new Date(Math.round(r[2] * 1000)).toISOString() + "," + r[3] + "," + r[4]);
    }
    return lines.join("\n") + "\n";
  }


  /* ---------------------------------------------------------------- settlement evidence
     A JavaScript port of evidence/sla.py (evidence 0.1). Times are integer milliseconds UTC. */
  var MS_DAY = 86400000;
  var EVIDENCE_ENGINE = "evidence 0.1";
  function dayIndex(ts) { return Math.floor(ts / MS_DAY); }
  function isBusinessDay(d, hol) { return (((d + 3) % 7) + 7) % 7 < 5 && !hol.has(d); }
  function deadlineMs(startMs, mode, value, hol) {
    if (mode === "hours") return startMs + value * 3600000;
    if (mode === "tn") {
      var d = dayIndex(startMs), c = 0;
      while (c < value) { d++; if (isBusinessDay(d, hol)) c++; }
      return (d + 1) * MS_DAY;
    }
    throw new Error("mode must be hours or tn");
  }
  function nearestRank(sorted, p) {
    var n = sorted.length;
    if (n === 0) return null;
    var k = Math.max(1, Math.floor((p * n + 99) / 100));
    return sorted[k - 1];
  }
  function wilson(s, n) {
    if (n === 0) return null;
    var z = 1.959963984540054, ph = s / n, den = 1 + z * z / n;
    var centre = (ph + z * z / (2 * n)) / den;
    var half = z * Math.sqrt(ph * (1 - ph) / n + z * z / (4 * n * n)) / den;
    return [Math.max(0, centre - half), Math.min(1, centre + half)];
  }
  function numSort(a) { return a.slice().sort(function (x, y) { return x - y; }); }
  function dist(vals) {
    var s = numSort(vals);
    return { n: s.length, p50: nearestRank(s, 50), p90: nearestRank(s, 90), p99: nearestRank(s, 99), max: s.length ? s[s.length - 1] : null };
  }
  function canonical(o) {
    if (o === null || typeof o !== "object") return JSON.stringify(o);
    if (Array.isArray(o)) return "[" + o.map(canonical).join(",") + "]";
    return "{" + Object.keys(o).sort().map(function (k) { return JSON.stringify(k) + ":" + canonical(o[k]); }).join(",") + "}";
  }
  function sha256Hex(bytes) {
    var r = sha256(bytes), h = "";
    for (var i = 0; i < 32; i++) h += (r[i] < 16 ? "0" : "") + r[i].toString(16);
    return h;
  }
  /* events: array of [ref, kind, tsMs] with kind start, handed or settled */
  function computeEvidence(events, mode, value, holidays, kMin, inputSha256, breachLimit) {
    var hol = new Set(holidays || []);
    breachLimit = breachLimit === undefined ? 200 : breachLimit;
    var per = new Map(), dataEnd = null, KIND = { start: 0, handed: 1, settled: 2 };
    for (var i = 0; i < events.length; i++) {
      var e = events[i], k = KIND[e[1]];
      if (k === undefined) continue;
      var ts = Math.round(e[2]);
      if (dataEnd === null || ts > dataEnd) dataEnd = ts;
      var rec = per.get(e[0]);
      if (rec === undefined) { rec = [[], [], []]; per.set(e[0], rec); }
      rec[k].push(ts);
    }
    var an = { no_start_event: 0, duplicate_start: 0, duplicate_settled: 0, settled_before_collected: 0, handed_out_of_order: 0 };
    var rows = [];
    per.forEach(function (rec, ref) {
      var st = rec[0], hd = rec[1], se = rec[2];
      if (!st.length) { an.no_start_event++; return; }
      var start = Math.min.apply(null, st);
      an.duplicate_start += st.length - 1;
      var vse = se.filter(function (t) { return t >= start; });
      if (se.length && !vse.length) { an.settled_before_collected++; return; }
      var settled = vse.length ? Math.min.apply(null, vse) : null;
      an.duplicate_settled += Math.max(0, vse.length - 1);
      var vhd = hd.filter(function (t) { return t >= start && (settled === null || t <= settled); });
      an.handed_out_of_order += hd.length - vhd.length;
      var handed = vhd.length ? Math.min.apply(null, vhd) : null;
      rows.push([ref, start, handed, settled, deadlineMs(start, mode, value, hol)]);
    });
    var counts = { payments: rows.length, on_time: 0, late: 0, overdue: 0, pending: 0 };
    var durations = [], lateness = [], overdueBy = [], byDay = new Map();
    var side = { late_mainly_ours: 0, late_mainly_partner: 0, late_no_handed_event: 0, overdue_not_handed: 0, overdue_with_partner: 0 };
    var oursOn = [], partOn = [], oursLate = [], partLate = [], breaches = [];
    rows.forEach(function (r) {
      var ref = r[0], start = r[1], handed = r[2], settled = r[3], dl = r[4], d = dayIndex(start);
      var day = byDay.get(d);
      if (day === undefined) { day = { n: 0, on_time: 0, late: 0, overdue: 0, pending: 0 }; byDay.set(d, day); }
      day.n++;
      if (settled !== null) {
        durations.push(settled - start);
        if (settled < dl) {
          counts.on_time++; day.on_time++;
          if (handed !== null) { oursOn.push(handed - start); partOn.push(settled - handed); }
        } else {
          counts.late++; day.late++;
          lateness.push(settled - dl);
          var who;
          if (handed === null) { side.late_no_handed_event++; who = "unknown"; }
          else {
            var o = handed - start, p = settled - handed;
            oursLate.push(o); partLate.push(p);
            who = p > o ? "partner" : "ours";
            side[who === "partner" ? "late_mainly_partner" : "late_mainly_ours"]++;
          }
          breaches.push([settled - dl, ref, start, settled, dl, "late", who]);
        }
      } else if (dl <= dataEnd) {
        counts.overdue++; day.overdue++;
        overdueBy.push(dataEnd - dl);
        side[handed === null ? "overdue_not_handed" : "overdue_with_partner"]++;
        breaches.push([dataEnd - dl, ref, start, null, dl, "overdue", handed === null ? "ours" : "partner"]);
      } else { counts.pending++; day.pending++; }
    });
    var due = counts.on_time + counts.late + counts.overdue;
    counts.due = due;
    var days = Array.from(byDay.keys()).sort(function (a, b) { return a - b; });
    var coreObj = {
      engine: EVIDENCE_ENGINE, input_sha256: inputSha256 || "",
      settings: { mode: mode, value: value, holidays: Array.from(hol).sort(function (a, b) { return a - b; }), k_min: kMin },
      data_end_ms: dataEnd, counts: counts,
      settle_time_ms: dist(durations), lateness_ms: dist(lateness), overdue_by_ms: dist(overdueBy), side: side,
      side_medians_ms: {
        on_time_ours: nearestRank(numSort(oursOn), 50), on_time_partner: nearestRank(numSort(partOn), 50),
        late_ours: nearestRank(numSort(oursLate), 50), late_partner: nearestRank(numSort(partLate), 50) },
      anomalies: an,
      by_day: days.map(function (d) { var x = byDay.get(d); return { day: d, n: x.n, on_time: x.on_time, late: x.late, overdue: x.overdue, pending: x.pending }; })
    };
    var fingerprint = sha256Hex(utf8(canonical(coreObj)));
    breaches.sort(function (a, b) { return (b[0] - a[0]) || (a[2] - b[2]) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0); });
    var detail = {
      on_time_share: due ? counts.on_time / due : null,
      on_time_interval: wilson(counts.on_time, due),
      by_day_shareable: coreObj.by_day.map(function (r) { return r.n >= kMin ? r : { day: r.day, suppressed: true }; }),
      breaches: breaches.slice(0, breachLimit).map(function (b) {
        return { ref: b[1], start_ms: b[2], settled_ms: b[3], deadline_ms: b[4], lateness_ms: b[0], status: b[5], mainly: b[6] };
      }),
      breaches_total: breaches.length
    };
    return { fingerprint: fingerprint, core: coreObj, detail: detail };
  }

  var api = {
    STAGE_NAMES: STAGE_NAMES, REASONS: REASONS, Pipeline: Pipeline, LogBins: LogBins,
    sha256: sha256, hmacSha256Hex: hmacSha256Hex, parseCSV: parseCSV, parseTs: parseTs,
    guessTimestampFormat: guessTimestampFormat, guessColumns: guessColumns, guessEventCode: guessEventCode,
    buildEvents: buildEvents, runEvents: runEvents, makeDemoCSV: makeDemoCSV,
    DEMO_MEDIANS: MEDIANS, floorDiv: floorDiv,
    computeEvidence: computeEvidence, deadlineMs: deadlineMs, nearestRank: nearestRank, canonical: canonical,
    sha256Hex: sha256Hex, utf8: utf8, dayIndex: dayIndex, EVIDENCE_ENGINE: EVIDENCE_ENGINE, mulberry32: mulberry32
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.SN = api;
})(typeof globalThis !== "undefined" ? globalThis : this);

