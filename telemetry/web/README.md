# Browser page

index.html is one file. It runs settlement evidence and stage timing in the browser tab, makes no network requests and uploads nothing. It opens with synthetic demo data already loaded. The demo has faults put in by construction, and the panel marked Built in shows them, so you can see whether the report finds them.

To use it on your own file, choose a CSV of events and check the column mapping it proposes. Nothing is sent anywhere. For settlement evidence, the page shows the SHA 256 of your file and a fingerprint of the result. To confirm the fingerprint, run `python3 ../evidence/run_sla.py` on the same file and settings. ../evidence/README.md has a worked example with expected output. The fingerprint covers the settings, so use the same period, minimum group and holidays.

To open it locally, double click index.html.

To share a link, turn on GitHub Pages (Settings, Pages, deploy from the main branch). The page then opens at https://kevkingforever.github.io/sovereign-negentropy/telemetry/web/.

The test folder holds the cross check between this page's code and the Python code. See ../README.md.
