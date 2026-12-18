# RKV Ontology

A forward deployed engineering project for investigating delays, identifying affected customers and verifying internal tasks. The examples are fictional. No live accounts, messages, refunds or dispatches are connected.

## Reproduce a decision

Use Node.js 24. No dependencies or API keys. Open [the HTML demo](demo/RKV-Ontology.html) locally for the five generated profiles. The file-based pipeline below uses its own nine-row fixture and shares the same scoring engine.

```sh
node --test
mkdir -p runs
node run.cjs examples/incident runs/first
cat runs/first/tasks.json
```

Five orders become late. Four customers are affected. C8 already has a ticket and C1 breaks even. C7 has two newly late orders but gets one task. C9 gets the other. Open [the source files](examples/incident/) and compare the generated evidence with the due times. Choose a new output directory each time.

See [the simulation guide](demo/README.md), [stack](STACK.md) and [research](research/).
