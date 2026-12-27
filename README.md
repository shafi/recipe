# Saffron

A self-hosted family cookbook. One shared household login, an iPhone-friendly web interface, and Elasticsearch storage.

## Running

Build with `docker build -t saffron .`. Serve port 8080 behind HTTPS. Set PASSWORD for user `family`, ES to the HTTPS Elasticsearch origin, API_KEY to an encoded Elasticsearch API key with read and write access only to `family-recipes`, and CA to the mounted CA certificate path (defaults to /secret/ca.crt). Provision the index first with dynamic mapping disabled, kind as keyword and title, ingredients, tags, steps and notes as text. Back up this index regularly. Photos are stored in the document source.

Use Import & export to load XML or binary MacGourmet property lists or download a JSON backup. Imports skip existing document IDs. Keep the original exports because some metadata and image formats may not transfer. Website import supports public HTTPS pages with Recipe JSON-LD. Cooking timers require the page to remain active. Serving adjustments scale leading numeric quantities and common slash fractions. Pantry matching uses exact item names including quantities.

## Development

Run `python3 -m unittest discover -s tests` and `node --check app/app.js`. The server uses the Python standard library. The main branch publishes ghcr.io/shafi/recipe tagged with the commit SHA and latest. Promote the digest from the workflow summary in the private GitOps chart.
