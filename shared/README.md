# shared/

Files that both the frontend and the backend read, so each value is defined once
(like `lexicons/`, which holds the record schemas).

- `oauth-client-metadata.json`: the template of the app's OAuth client metadata
  document ("Log in with Bluesky"). The backend fills in `{SITE_URL}` and serves it at
  `/oauth-client-metadata.json` (`backend/api/oauth.py`); the frontend reads its
  `scope` (`OAUTH_SCOPE` in `frontend/src/login/oauthClientAdapter.js`). The Dockerfile copies this folder into both
  build stages. Besides writing the app's three record types, the scope allows
  `rpc:app.communitymap.getNotifications`: asking the user's PDS for a service auth
  token that proves to our backend which account is reading its notifications
  (`backend/identity/service_auth.py`).
- `naming-abbreviations.json`: the cryptic abbreviations no name may use ("msg",
  "btn", ...). The frontend's ESLint config (`id-denylist`) and the backend's
  `tests/test_naming.py` both read it, so the two stacks enforce the same list.
