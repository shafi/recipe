# Saffron

A self-hosted family cookbook. Individual Keycloak logins, an iPhone-friendly web interface, and Elasticsearch storage.

## Running

Build with `docker build -t saffron .`. Serve port 8080 behind HTTPS. Set ES to the HTTPS Elasticsearch origin, API_KEY to an encoded Elasticsearch API key with read and write access only to `family-recipes`, and CA to the mounted CA certificate path (defaults to /secret/ca.crt). Provision the index first with dynamic mapping disabled, kind as keyword and title, ingredients, tags, labels, steps and notes as text. Back up this index regularly. Photos are stored in the document source.

Use Import & export to load XML or binary MacGourmet property lists or download a JSON backup. Imports skip existing document IDs. Keep the original exports because some metadata and image formats may not transfer. Website import supports public HTTPS pages with Recipe JSON-LD. Cooking timers require the page to remain active. Serving adjustments scale leading numeric quantities and common slash fractions. Check ingredient names and tap Add selected, or tap Add all regardless of checkmarks. Both actions use displayed amounts and skip exact matches already on the active grocery list, including quantities. Pantry items can be added for restocking.

## Keycloak

Use one confidential OIDC client per deployment. Register it once with Keycloak dynamic client registration using a single-use initial access token. Request the authorization code grant, client_secret_post, RS256 and the exact redirect URI `https://your-host/oidc/callback`. Supply `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` via a Kubernetes Secret. Set `OIDC_ISSUER` to the HTTPS realm URL and `APP_ORIGIN` to the HTTPS application origin. The app must be able to reach the issuer over trusted TLS. No Keycloak admin credentials are required at runtime.

In the Keycloak apps realm, add cookbook users directly to the top-level `/saffron` group. Configure a Group Membership mapper on the Saffron client's dedicated scope with full paths enabled, claim name `saffron_groups` and Add to ID token enabled. The app requires the exact group path in the signed ID token on login. No deployment is needed for membership changes. Personal tokens issued before group authorization remain blocked. The separate service token is independent of realm accounts. Sessions last eight hours in memory on one replica and end on pod restart. Signing out ends the Saffron session locally. The next sign-in prompts for credentials. Agent access uses its own bearer token.

New recipes record the signed-in creator. File imports use the importing account, including restored backups. Later edits preserve the creator. Older recipes show an unknown creator and agent additions show MCP agent.

## Development

Install `pip install -r app/requirements.txt` and run `python3 -m unittest discover -s tests` and `node --check app/app.js`. The main branch publishes ghcr.io/shafi/recipe tagged with the commit SHA and latest. Promote the digest from the workflow summary in the private GitOps chart.

## Personal favorites

Tap the heart on a recipe card and choose My favorites to filter the shared cookbook. Favorites follow your Keycloak user ID across devices and personal MCP tokens. The shared service token cannot see or set personal favorites. JSON backups include only the exporting account’s favorite flags. Importing a new recipe applies its favorite flag to the importing account. Existing recipes are skipped.

## Multi-part recipes

Use **Add section** for each component, such as dough, filling or glaze. Each section has a name, ingredients and directions. Move or remove sections in the editor. To divide an existing list, place the cursor on the first ingredient of the next section and click **Split at cursor**. Directions stay in the original section until you move them. In cooking view, jump to a part or select its ingredients for groceries. The first section may be unnamed. For MCP or pasted text, use matching `## Filling` headings on separate lines in the ingredients and steps. A short line ending with a colon also starts a section. Ingredient numbers run across the recipe, excluding headings.

## Cooking and searching

Tap **Start cooking** on a recipe to open Cook mode. It keeps the recipe's chosen servings and units and keeps the screen awake. It starts with an ingredient checklist, then shows one step at a time with Back and Next. Each step lists the ingredients it uses and offers one-tap timers for durations in its text. Several timers can run at once, and each chimes and vibrates when done. The first timer asks permission for notifications. A timer that ends while Saffron is in the background or Cook mode is minimized also shows one, and tapping it returns to the cook. Notifications need the browser running, so they don't arrive on a locked phone. A small service worker at /sw.js shows them and doesn't cache or intercept requests. The elapsed time, all ingredients, quick notes and photos stay available throughout. Notes record their step. The cook is saved to your account, so your devices share it. A cook started on your phone appears on your laptop as a Resume banner, and steps, checklist ticks, notes, photos, timers and LET'S EAT! follow within a few seconds. Each device shows changes at once and keeps unsent ones through reloads and lost connections. Stopping or logging the cook ends it everywhere. In-progress cooks are stored as one cook-<member> document per member in the saffron-logs index. They are excluded from member lists and backups, and only their owner can see their photos at /cook-photo/<key>. Tap **LET'S EAT!** to review your notes and cook time, then rate the recipe. The log opens with the start date, a guessed meal, the time, notes and photos filled in. **Log recipe** still records a cook done without Cook mode.


Open a recipe and select Share. Links use a stable path like `/share/apple-pie`, with numbered suffixes for duplicates. Renaming a recipe keeps the original link. Legacy ID links also work. Use the device share sheet or copy the link to send it to another Saffron member. The recipient signs in through Keycloak before the saved recipe opens. Serving changes made during cooking stay on your device.

Categories and tags have separate comma-separated fields. Open Browse → Added by to filter by creator. Each creator has a recipe count, and older recipes without attribution appear under Creator unknown. You can also search by name, category or tag. Select a category and combine tags to narrow your results. Only recipes matching all selected tags are shown. Remove individual filters or use Clear all to reset the search. Search updates locally on each keystroke and adds Elasticsearch matches. Existing installations must add a text mapping for the new `labels` field.

In the recipe editor, enable **Keep ingredient quantities fixed when servings change** to adjust the serving count without scaling ingredients, directions or groceries. This setting is saved with the shared recipe and defaults to off. You can still scale the batch explicitly by tapping a quantity.

Tap a quantity to set the batch size, e.g. change 1 lb chicken to 2 lb or 32 oz. A number alone uses the displayed unit. Switch between original units, metric and US customary. Mass and volume stay separate. These adjustments carry over into groceries and leave the saved recipe intact.

Directions recognize exact, unique ingredient names. For precise references use `{{1}}` for the first nonempty ingredient line, `{{2}}` for the second and so on. Recheck references after reordering ingredients. Review ranges, divided ingredients, unrecognized units, cooking times and pan sizes manually.

Gentle seasoning uses the [Kansas State Extension recommendation](https://www.ksre.k-state.edu/fcs/agent-resources/lesson-series/fcs-lesson-series/MF2920%20seasoning%20with%20herbs%20and%20spices%20fact%20sheet.pdf) of 1.5 times the herbs and spices when doubling. For other increases we interpolate using factor raised to log2(1.5), a heuristic. It only affects recognized seasonings. The selected ingredient, reductions and recipes with detected leavening stay proportional. Use proportional mode for other baking recipes or precise formulas.

## Agent access

Open your account → Personal MCP tokens. Name a token, choose its lifetime and copy it once to your client's secret store. Copy instructions provides a separate prompt for an AI chat that contains no credential. Revoke individual tokens from the same screen. Personal tokens act as their creator until revoked or expired, independently of browser logout and Keycloak account status. Revoke tokens before disabling an account.

Provision a separate saffron-tokens Elasticsearch index with dynamic mapping disabled, owner as keyword and created and expires as long. Supply a read/write key restricted to that index in /secret/TOKEN_API_KEY or TOKEN_API_KEY. Only token digests and metadata are persisted. The optional shared service token still uses /secret/MCP_TOKEN or MCP_TOKEN for local development. Set MCP_ORIGIN to the exact HTTPS origin for browser clients. Only share the token with agents trusted to read and write the whole cookbook. Do not put it in a URL or commit it.

Configure a Streamable HTTP client with endpoint /mcp and an Authorization header containing Bearer followed by a space and the token. The server supports MCP versions 2025-03-26, 2025-06-18 and 2025-11-25. Tools include search_recipes, get_recipe, add_recipe and update_recipe. Search supports offset pagination. Tags and categories are comma-separated strings. Ingredients and steps are newline-separated strings. No delete tool is exposed. add_recipe and update_recipe return photoUrl, a link that opens the recipe's editor at the photo field. Agents should share it so the user can pick a picture in the app, because a real photo is too large to send as tool arguments. To attach a picture from the web, pass photoSourceUrl with a public https link to a JPEG, PNG or WebP image of up to 10 MB. The server downloads it on port 443 only, after checking that every address the host resolves to is public, and connects to the checked address. It re-checks each of up to three redirects and stops after 15 seconds. The image is then processed like any other photo. Results include hasPhoto. The pod needs outbound HTTPS access for this to work. They also accept an optional photo as a JPEG or PNG base64 data URL. Keep the data URL under 480,000 characters. The whole /mcp request must stay under 512 KB, or the server answers 413 before checking the photo. The server decodes it, applies the EXIF orientation, shrinks it to at most 960px, flattens transparency onto white and saves it as a JPEG without metadata such as location. On update, an empty photo removes it. get_recipe returns hasPhoto instead of the image.

For Codex with a local Kubernetes tunnel, run the following in a terminal and leave it open.

```sh
kubectl -n recipes port-forward service/recipes 18080:8080
```

In a second terminal, load the secret and register the server. Start the client from a shell with the variable set.

```sh
export SAFFRON_TOKEN="$(kubectl -n recipes get secret recipes -o jsonpath='{.data.MCP_TOKEN}' | base64 -d)"
codex mcp add saffron --url http://127.0.0.1:18080/mcp --bearer-token-env-var SAFFRON_TOKEN
```

Run `node --test tests/cooking.test.js` for scaling and direction tests.

### Feedback

Signed-in users can choose **Send feedback** from the account menu or page footer. Reports are public in shafi/recipe. Saffron sends only the title and details. For direct submission, mount a fine-grained GitHub token at `/secret/FEEDBACK_TOKEN` using the existing `recipes` Kubernetes Secret. Limit repository access to shafi/recipe and grant Issues read/write. Issues appear under the token owner's account. Without the token, users finish submission on GitHub themselves.

### Cooking logs and Social

Choose **Log recipe** on a recipe, optionally enter how long you spent cooking as a duration or start and finish times (a finish before the start counts as the next day), answer the ranking questions, and save to share with all signed-in members. Each member has a separate ranking per category. The recipe’s shared star rating is independent. The feed and Day, Week and Month views use the date entered by the cook. Open a log to comment, edit your own details or score, or remove your companion tag.

Personal MCP tokens support preview_ranking, log_recipe, update_log, set_recipe_score, list_logs, search_members, remove_my_tag, get_log, heart_log, comment_on_log and get_my_stats. Send cookMinutes for time spent cooking, or 0 for none. Use a unique requestId for each cook and reuse it on retries. Provide cookedOn as YYYY-MM-DD and utcOffset in minutes east of UTC when local dates differ. Add pictures in the app via the saved link.

The dedicated saffron-logs Elasticsearch index maps owner as a keyword with dynamic mapping off. Mount its read/write key as /secret/LOG_API_KEY. Member documents contain logs, comments, hearts and ordered rankings. Conditional writes retry conflicts. JPEGs are stored separately by content hash. Removing a picture drops its reference. Unreferenced image documents remain in storage.

JSON backups include social and socialPhoto records. Ordinary imports skip these so members cannot impersonate each other. For disaster recovery, an administrator can restore trusted backups into an empty saffron-logs index while the app is offline. Index each social record’s data using data.owner as its ID and each socialPhoto record’s data using key as its ID. Keep the original Keycloak subject IDs.

### Cooking stats

Open your account → **My cooking stats** to see your own cooks by category and meal, favorite ingredients, ingredient totals, streaks, favorite cooking day, scores, companions, hearts, comments and how often others cook recipes you added. Choose All time, This year or Last 30 days. Charts show the recipes you made, cooks by month stacked by your top five categories (the rest fold into Other), and time cooking by month. Months run from your first log. Each chart has hover details and a table view. Time totals count only cooks with a recorded time. Every figure covers logs cooked in that range, except recipes added and first-cooked dates, which are all time. Only you can see your stats. The get_my_stats MCP tool returns the same numbers for personal tokens.

Each log saves its category and a normalized ingredient list, without quantities, units or headings, so later recipe edits don't change past stats. Logs saved before this feature are snapshotted from the current recipe the first time stats load.
