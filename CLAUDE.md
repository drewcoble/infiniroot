# infiniroot agent notes

## Pushing and Vercel deploys

- Push once per ready PR, not once per commit. Commit locally as you go and push when the PR is ready for review (and once per review round).
- Vercel builds only `develop` and `main` (`git.deploymentEnabled` in each app's `vercel.json`). Every push to those branches creates a deployment in every Vercel project, skipped ones included, and the account is capped at 100 deployments a day.
- Each app's `vercel.json` `ignoreCommand` lists the folders that app builds from. When an app starts using a new shared folder, add it to that list, or Vercel will skip builds the app needs. Keep the command under 256 characters: Vercel rejects a longer one and fails every deployment of that app.
