## General Authorization Setup

For authorization to work in a local environment, the frontend must be running with host 127.0.0.1. 'localhost' will not work due to the AT protocol's specifications. For example,
```bash
npx vite --host 127.0.0.1
```
For authorization to work in a deployment environment, ensure that all information in `frontend/auth/oauth-client-metadata.json` is correct. 
In particular, the `client-id` should point to the metadata file on the deployed server.
Additionally, the `scope` field may need to be updated depending on future features. 
For local developement, make sure to update the `scope` field in the `buildClientID` function of `frontend/auth/auth.js` as well.

## Authorization Testing Setup

To use the authorization tests, create a `.auth` folder OUTSIDE the repository (but within the same parent folder), add a `credentials.js` file, and fill it out using a valid username and password.
The file should export two variables, "USERNAME" and "PASSWORD". Both should be strings. Consider using a test account rather than one you care about.
While the gitignore should offer some protection, be VERY careful to not commit a credentials file to the repository. Again, the credentials file should not be stored in the repository.