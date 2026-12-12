# ai

Streamflow AI assets: the token-lock skill, provider plugin manifests, and the
eval harness that measures whether real agent hosts load and use them.

## Setup

```bash
pnpm install
```

## Task graph

```bash
pnpm nx graph        # visualize projects and targets
pnpm nx show projects
```

## CI

No CI. Evals run locally on a machine where the model CLIs are logged in.
