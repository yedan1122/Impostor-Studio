# Impostor Studio

## What it is

A local web tool that turns a 3D model into an octahedral impostor: a flat, camera-facing card that shows a baked image of the model from the nearest of 64 view directions, cut into 8 horizontal strips to save fill rate, with optional depth parallax.

## Who uses it

One technical artist or graphics programmer at a desk, preparing vegetation or hard-surface assets for a web scene. They already know what an impostor is. They will run it repeatedly on a batch of models and inspect the result closely before exporting.

## Job to be done

Drop a model in, watch the bake, judge the quality by rotating the card, then download a GLB plus two atlases and a spec JSON that another engine can load.

## Truths the UI must not contradict

- The bake takes seconds, not milliseconds. Progress must be real.
- Baked output can be worse than the source: strips cut the silhouette, parallax is one or two fixed-point steps.
- Numbers matter more than adjectives: radius, coverage share, strip share, atlas size.
- Everything is local. No upload, no account.

## Modes

Operate. The visitor completes a task. Precision and restraint beat expression.

## Out of scope for the UI

Editing materials, retopology, animation, cloud storage.
