# Upgrade, backup and restore

This guide is for the person who looks after one deployed copy of the CRM.

**Not verified:** nobody has run the Cloudflare commands of this guide against a real account for this
project. The commands and the limits come from the Cloudflare documentation, read on 2026-11-19.

## How a new version reaches your copy

The Deploy to Cloudflare button made a copy of the repository in your GitHub or GitLab account. The copy
is not a fork. Cloudflare builds and deploys your copy each time you push to its main branch.

So an upgrade has two steps: bring the new commits into your copy, then push.

```sh
git clone https://github.com/YOUR-ACCOUNT/YOUR-COPY.git
cd YOUR-COPY
git remote add upstream https://github.com/therecluse26/zepto-crm.git   # the original project
git pull upstream main
git push
```

If you deploy from a terminal and not through the button:

```sh
git pull
pnpm install
pnpm run deploy
```

## What the deploy command does

`pnpm run deploy` does three steps, in this order:

1. `vite build`: it builds the web app.
2. `wrangler d1 migrations apply DB --remote`: it applies each new database migration.
3. `wrangler deploy`: it deploys the Worker and the web app.

The database changes first. Then the new Worker starts. If a migration fails, the deploy stops and the
old Worker continues to run.

## Database migrations

- The migrations are the SQL files in `migrations/`. Wrangler records which files it applied in the
  table `d1_migrations`. It applies each file one time.
- Migrations are **forward only**. There is no file that undoes a migration.
- Rule for contributors: a migration must not break the Worker version that runs before the deploy
  finishes. Add a column or a table in one release. Remove an old column in a later release.
- Do not edit a migration file that is already applied. Add a new file with `pnpm db:generate`.

## Before a risky upgrade

Write down the time. D1 keeps the history of the database, and you can restore the database to any minute
of that history. This function is named Time Travel.

| Plan         | History that D1 keeps |
| ------------ | --------------------- |
| Workers Free | 7 days                |
| Workers Paid | 30 days               |

You do not have to start a backup. Time Travel is always on.

## Restore the database

`crm` in these commands is the name of the database (`database_name` in `wrangler.jsonc`).

1. Look at the restore point for a time. The time is in RFC 3339 format, with your time zone offset.

   ```sh
   npx wrangler d1 time-travel info crm --timestamp=2026-11-19T09:30:00-05:00
   ```

2. Restore. **This command replaces the current data of the database with the data of that time.**
   Changes after that time are lost.

   ```sh
   npx wrangler d1 time-travel restore crm --timestamp=2026-11-19T09:30:00-05:00
   ```

3. If the restore goes back across a migration, the database is older than the Worker. Deploy the
   commit that ran at that time, or apply the migrations again with `pnpm run deploy`.

Cloudflare allows 10 restores in 10 minutes.

## A copy of your data outside Cloudflare

`wrangler d1 export` does **not** work for this database. The search index uses virtual tables (FTS5), and
Cloudflare does not export a database that has virtual tables.

These ways work:

- **CSV export in the app.** Open People, Companies or Deals, open the **Import and export** menu, then select **Export this
  view to a CSV file**. The file has the records of the view. It does not have the timeline.
- **The REST API.** A script with a read-only API token can read every record, each timeline and each
  task. See [api-reference.md](api-reference.md).

A full SQL export of the database is not available in this version.

## Go back to an earlier version of the app

1. Restore the database to a time before the upgrade, if the upgrade changed the database.
2. In your copy of the repository, go back to the earlier commit and push. Cloudflare deploys it.

## Move to the Workers Paid plan

The app needs no change. The daily limits of the free plan go away, and the database can grow to 10 GB.
Set the variable `IMPORT_DAILY_WRITE_CAP` to `0`, so a large import does not pause at 80,000 rows.

## Change the product name

The name is one constant: `PRODUCT_NAME` in `src/shared/config.ts`. Change it, then deploy.
