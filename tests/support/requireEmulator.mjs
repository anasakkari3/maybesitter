// An emulator test without an emulator talks to whatever Firestore this
// machine's own Google credentials reach, which can be production.
if (/\.emulator\.test\.[cm]?[jt]s$/.test(process.argv[1] ?? '') && !process.env.FIRESTORE_EMULATOR_HOST) {
  console.error('Refused: emulator tests need FIRESTORE_EMULATOR_HOST. Run them with `npm run test:emulator`.');
  process.exit(1);
}
