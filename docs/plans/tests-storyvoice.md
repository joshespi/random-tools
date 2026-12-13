> Delete this file once every section below is done (or moved elsewhere). Remove a section as soon as it's completed.

# Storyvoice and Picker test follow-ups

## Cover Picker reel timing and Storyvoice Unicode previews in the browser

- **Why.** The Picker unit suite covers IDs and decay, and the Storyvoice server suite covers character limits. Neither exercises the browser code that records a pick after the reel or trims an opening preview.
- **Where.** `src/assets/picker.js`, `doPick`, and `src/storyvoice.php`, `openingOf` and `generate`.
- **Proposed approach.** Start with a browser smoke check. Add automated cases if the branch gains a browser harness. Reuse an existing harness if the branch is integrated into another checkout first.
- **Door.** Two-way. Test coverage only.
- **Risks and open questions.** Use a fixed Picker choice so the test does not depend on randomness. Intercept Storyvoice's generate request so the preview check does not require a real narration.
- **Suggested scope.** Switch sets while a pick animates and verify the history belongs to the starting set. Reset while a pick animates and verify the cleared history stays empty. Preview 500 and 501 emoji and text with punctuation around the cutoff. Verify short previews remain intact, long previews contain whole code points, and the punctuation breakpoint is measured in code points.
- **Verification.** Run `docker compose up -d --build`, then check Picker and Storyvoice at `http://localhost:8083` using the cases above.
