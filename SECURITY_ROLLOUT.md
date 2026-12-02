# Security changes: rollout notes

Deploy the website and Firestore rules together. Back up the database before future changes to production rules.

- The rules were tested in the Firestore emulator with authenticated and unauthenticated clients. Run `firebase emulators:exec --only firestore --project demo-dakarlaton "node --test tests/firestore.rules.test.mjs"` to repeat the tests; Java and the Firebase CLI are required.
- The public directory now reads `public_profiles`, which contains only an allowlist of public fields. Existing designer profiles are published to that collection when their owners sign in. Until then, they will not appear in the directory. A reviewed, consent-aware migration is needed if all existing profiles must appear immediately.
- Email verification uses Firebase's email link. Phone and LinkedIn login and phone verification are disabled until real providers are configured.
- Job creation and applications require a signed-in Firebase account with a verified email. Existing demo accounts no longer qualify.
- The existing scheduler runs in visitors' browsers. With the stronger rules, only the listing owner can update a listing; scheduled status changes are not reliable when the owner is offline. Move scheduling to a trusted server before relying on automatic publishing or expiry.
- Applications are stored, but this project has no verified employer inbox or notification delivery. Applicants are told to contact the employer directly. Implement and test delivery before claiming employers automatically receive applications.
- Review and replace the remaining sample job listings, testimonials, and other marketing claims before publishing them as real information.
