# Updating the Mezze app

Public releases are source tags. There is no binary update feed for this repository.
Use the [source installation instructions](../../README.md#run-it-from-source)
after checking out the new tag. Keep your data directory when rebuilding.

## Who can publish

The updater checks a signed manifest before accepting a prebuilt app. Source
tags do not provide these manifests. A local build can use an explicitly
configured repository as described in the [README](../../README.md#updates).
