# Security changes: rollout notes

Deploy the website and Firestore rules together. Back up the database before future changes to production rules.

- The rules were tested in the Firestore emulator with authenticated and unauthenticated clients. Run `firebase emulators:exec --only firestore --project demo-dakarlaton "node --test tests/firestore.rules.test.mjs"` to repeat the tests; Java and the Firebase CLI are required.
- The public directory now reads `public_profiles`, which contains only an allowlist of public fields. Existing designer profiles are published to that collection when their owners sign in. Until then, they will not appear in the directory. A reviewed, consent-aware migration is needed if all existing profiles must appear immediately.
- Email verification uses Firebase's email link. Phone and LinkedIn login and phone verification are disabled until real providers are configured.
- Job creation and applications require a signed-in Firebase account with a verified email. Existing demo accounts no longer qualify.
- The existing scheduler runs in visitors' browsers. With the stronger rules, only the listing owner can update a listing; scheduled status changes are not reliable when the owner is offline. Move scheduling to a trusted server before relying on automatic publishing or expiry.
- Listing owners can read applications for their own jobs in the Applications tab. The site does not automatically email employers: applicants can use the email button to compose and send their application themselves. Existing jobs that were posted on someone else's behalf may not be owned by the company in Firebase.
- Three existing public jobs were created without a status. Their IDs are explicitly allowed for direct public reads while they remain unscheduled and have no status or expiry; newly created jobs must have a status. The eight other status-less sample jobs were already excluded from the site. This compatibility list can be removed after a verified migration sets the three listings' intended statuses.
- Review and replace the remaining sample job listings, testimonials, and other marketing claims before publishing them as real information.
