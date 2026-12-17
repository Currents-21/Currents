# Currents

The day's news, explained simply, for South African teens: daily top stories, questions, polls, debates, history and games.

**Live app:** https://currents-21.github.io/Currents/

- `index.html`: the app
- `data/`: the news editions. Updated automatically every morning (about 05:25) and at midday (about 11:50), South African time.
- `manifest.webmanifest`, `sw.js`, `icons/`: let people install Currents on their phone's home screen.
- `scripts/`: an optional news robot that can run on GitHub Actions with an Anthropic API key (not needed for the daily updates).

## Shared mode (Firebase)
- `firebase.js` is the Firebase web SDK (v10.14.1, app + auth + firestore) bundled into one file.
- `firestore.rules` are the database security rules. Paste them into Firebase > Firestore Database > Rules and publish.
- To make someone an admin: in Firestore, add a document in a collection called `admins` whose ID is their Account ID (shown in Profile > Your account > More).
