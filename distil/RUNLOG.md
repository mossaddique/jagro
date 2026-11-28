# Distil Labs run log: the local Listen model

Account: the owner's Distil Labs account. Jobs run one at a time on this plan.

| Step | Job id | State on 28 Nov, 19:05 CET |
|---|---|---|
| Seed dataset uploaded (8 examples, task, tools, settings) | `fbfda345-3deb-47b1-9e84-3b4e9736e729` | done |
| Test set generated, 235 rows | `7cc23032-ecb2-4831-bf01-dd413b2d23b9` | done, estimated cost 1.36 USD |
| Training set generation, target 800 rows | `91f588de-b680-4509-8cb1-392cb1ec7260` | started, estimated cost 11.79 USD |
| Train Qwen3.5-2B | none yet | not started |
| Train Qwen3.5-0.8B for comparison | none yet | not started |

## What a check of the test set showed

- 234 of 235 rows quote words that are in the answer line. The pipeline drops the other
  kind at run time anyway.
- Spread of keys: note 69, ownership 36, roof covering 36, timing 35, interest 32, listed
  building 25, hot water 19, neighbour distance 16, heating type 12, existing system 10,
  meter cabinet state 4, scaffolding 3. 51 rows are small talk. Meter cabinet and
  scaffolding are thin: add seed examples for both before a second round.
- Some labels are arguable ("five or six metres" became 6). Read 30 rows before trusting
  the score.

## To continue

```
distil dataset status 91f588de-b680-4509-8cb1-392cb1ec7260
distil slm create-from-dataset --dry-run 91f588de-b680-4509-8cb1-392cb1ec7260
distil slm create-from-dataset --output json 91f588de-b680-4509-8cb1-392cb1ec7260
distil slm status <slm-id>
distil slm metrics <slm-id>
distil slm download <slm-id>
```

For the 0.8B comparison, copy `listen/config.yaml`, set `student_model_name: Qwen3.5-0.8B`
and pass it with `--config`. Report base and tuned scores side by side in the README, with
the row count, and say that the test set is synthetic.

An earlier job on this account, `1d147ba7-2a61-4a84-bd03-ca66ae3e3aec`, belongs to a
different idea and is not part of this product.
