# Review 12: fixing what review 11 found

24 December 2026. One slice at a time, each with one cold Sonnet review of its diff. Findings were reproduced before they were accepted.

## Slice 1: A1, A2, A3, B1, B2, B3

| Finding | Outcome |
|---|---|
| A waiting all-clear went out after she dismissed the events of an app that was refusing again | Accepted. The app's latest answer must now be a yes or a no to an event |
| The same when the app refused once, which raises no alert | Accepted. Same rule |
| An all-clear that failed once and then had to wait counted the wait as tries, and was lost | Accepted. Waiting restarts its hour |
| No test noticed one sender's alert holding back another's | Accepted. A test for it, and one for an all-clear while requests are being turned away again |
| Two workers and a slow message address can deliver messages in the wrong order | **Not changed.** It was there before. It needs two workers, as during a deploy, and a relapse in those seconds |
| No test notices if the page never listens for "offline", or if the `/` handler isn't connected | **Not changed yet.** It needs a browser. Checked by hand in Chromium, and D6 in review 11 covers it |
| Events already turned down with 402, 421, 423 or 499 stay so after the update | **Not changed.** "Send these again" is there for them |

**A rule review 11 didn't ask for.** Letting every relapse through would have sent an app that goes back and forth two messages a time, all day. So all-clears are limited to one an hour. The cost: after a relapse she may hear up to an hour late that it is well.
