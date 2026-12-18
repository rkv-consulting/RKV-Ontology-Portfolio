# Learn engineering with RKV

Spend 30 minutes on one skill. Predict what the program will do, change one thing, run it, then explain what happened without reading the code. Move on when you can explain one failure.

| Lesson | What you do | You understand it when you can answer |
|---|---|---|
| 1 · Complete data | Download RKV-Lesson-01.html, open it in a browser, remove K5 and replace it with K99. | Why can two files with nine rows disagree? |
| 2 · Money | Keep K5 but change its amount. Write one failing test for a mismatch against an independent price record. Use integer cents. | Why can correct IDs still give us the wrong financial decision? |
| 3 · Relationships | Join orders to customers by ID. Group K1 and K5 under C7. Check which other C7 orders miss the deadline. | Why does counting orders overstate how many people to call? |
| 4 · APIs | Fetch orders two at a time from a mock server. Lose the last page, then replay the request. | How do you know the whole file arrived? |
| 5 · Time | Compare the time the source exported data with your current clock. Simulate an old ticket list. | Why might a complete export still cause a duplicate task? |
| 6 · Authorization | Run the same proposal twice. Change the source between preview and approval. | Who approved what, and what did the destination actually store? |
| 7 · AI | Ask one model to extract a delay from ten invented emails. Include one with no date. Compare with your own labels. | When should the model ask a human, and why should code own the money calculation? |
| 8 · Customer proof | Ask an operator for their last missed handoff. Compare suggestions to their actual decisions on approved examples. | Did the intervention lead to completed work, or just create another ticket? |

Only lesson 1 has an interactive page. The others are practice goals. The CLI already demonstrates parts of lessons 3 and 6. Keep data fictional until an operator authorizes a scoped pilot.

## First code exercise

Read [the check](../integrations/csv/check.cjs) and [the tests](../tests/completeness.test.cjs). In your own words explain why a list produced from the damaged file cannot prove that every order arrived. Then try writing the missing-ID loop without looking.

Run `node --test tests/completeness.test.cjs` from the project root. For the full suite run `node --test`. Regenerate the lesson with `node lessons/build.cjs` after changing the shared check.

## Good resources in order

- [Node.js introduction](https://nodejs.org/en/learn/getting-started/introduction-to-nodejs) for the existing project.
- [CS50 Python](https://cs50.harvard.edu/python/) for functions, loops, tests and files. Rebuild just one check in Python.
- [PostgreSQL joins](https://www.postgresql.org/docs/current/tutorial-join.html) for linking orders to accounts.
- [FastAPI tutorial](https://fastapi.tiangolo.com/tutorial/) for your first mock API.

## One recording per useful change

Show the problem, predict the outcome, run the test and explain one limitation. Use a synthetic example for a 60-second video. Keep customer names, tokens and private browser tabs out of the recording. Describe your own contribution and AI assistance accurately. Ask one operator how they catch this problem today.
