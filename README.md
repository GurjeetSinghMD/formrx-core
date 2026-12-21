# FormRx Core

**The source says 4 hours a week. The proposed form says 8. What should go in the box?**

Open [formrx-core.html](./formrx-core.html) locally after downloading the repository. Select **Length** to see why the answer stays blank. Try **4 hours weekly** to check the revised draft. Select **Return date** to see why an exact date can still require a human decision.

This is a small, runnable excerpt from the retired FormRx project. It preserves two original JavaScript modules for checking source text, citations and proposed form fields. The offline example supplies two fictional forms and handwritten proposals. It requires no account, installation, model key or internet connection.

## Run it from a terminal

Use Node.js 22 or later in the extracted folder. There are no packages to install.

```sh
node example/run.js
node --test
node build.js
```

The commands print the proposed answers and their sources, run the tests and rebuild the self-contained HTML file. The browser example uses the same rules as the terminal example.

## What to look for

| Field | Proposed | Draft | Reason |
| --- | --- | --- | --- |
| Length | 8 hours weekly | Blank | The cited sentence says 4 hours. |
| Leave type | Training leave | Training leave | The words match. |
| Return date | June 18 | Blank | A reviewer must make the decision. |
| Room | Room 12 | Blank | The example supplies a low confidence score. |

Try **Equipment request** next. The rule that checks the surrounding words catches “extra labels” when the full sentence says “No extra labels requested.”

It also has a useful failure case. The original text rule accepts “Blue envelope” against “blue crate” because the two share a word. The example adds a stricter check for this small set of direct quotations. That check can reject a correct paraphrase. Even an exact quote could answer the wrong question.

## Read the code

- [Source and field checks](lib/processing-integrity.js) verify page coverage, find quote offsets, check proposed values and enforce field limits.
- [Review rules](lib/chart-packet.js) represent gaps, check citations and flag fields for a person to decide.
- [Example](example/review.js) runs both original modules. It keeps a proposed value only when the rules allow it, no decision is pending and it matches the sole verified quotation ignoring case. This last comparison is specific to the example.
- [Core tests](test/core.test.js) and [example tests](test/example.test.js) document the expected behavior and its limits. Passing tests measure repeatability on these examples. They cannot establish clinical accuracy.

## Scope

Use fictional material only. Never submit real records, credentials or screenshots containing private information. The demo has no upload or free-text entry. It neither extracts text from a PDF nor generates, signs or sends a document. The hosted service, database, template collection, deployment tools and model integrations are excluded. This educational code is unsuitable for clinical decisions or unattended form completion.

[MIT License](LICENSE)
