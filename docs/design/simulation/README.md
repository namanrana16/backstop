# Simulation of the delivery rules

Throwaway code, kept only as evidence for the numbers in reviews [00](../reviews/00-responses.md), [04](../reviews/04-engine-simulation.md) and [05](../reviews/05-astra-plan.md). It is not part of the product, and none of it should be copied into the product.

It runs the claim and finish rules as SQL on a real Postgres, with a pretend clock and a scripted app.

| File | What it is |
|---|---|
| `engine.py` | The rules, as SQL, plus checks after every step. Written by the review agent |
| `scen.py` | The review's scenarios |
| `compare.py` | The runs that decided on strikes, used in draft 3 and since dropped |
| `policy.py` | Astra's rules and the final rules side by side. `Final` is the rule set the spec uses |

To run it you need Python 3, `pip install "psycopg[binary]"` and an **empty** Postgres 15 or newer. It deletes and recreates a schema called `s`.

```bash
export SIM_DSN="host=localhost port=5432 user=postgres dbname=sim"
python3 compare.py 1    # quiet shop, outages, crashes
python3 compare.py 2    # crash loops, steady traffic, 24-hour outage
python3 policy.py 0 1   # every situation in review 05, about 10 minutes
```

Not covered: alerts, the sentence, the follow-up list, and real network calls. `engine.py` uses draft 2's column names, and still has the incident tables that draft 4 dropped.
