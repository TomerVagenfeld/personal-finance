# cal-fetch

Downloads Cal's "all cards, last 90 days" export (the `transactions-all` page)
for each bank account into a `cal-imports` folder. The app's import page lists
new files there ("📥 קבצים חדשים מכאל") and loads them into the usual preview;
days already imported are skipped by the duplicate check.

## How a run goes

1. A Chrome window opens on Cal. It uses its own profile in
   `%LOCALAPPDATA%\cal-fetch\profile`, separate from your everyday Chrome.
2. If you're not logged in, a notification asks you to log in. The script
   switches the login to "כניסה עם שם משתמש" (the default is a one-time SMS
   code); Chrome fills in the password if you saved it in this window. You
   click "כניסה". The script never types, reads or stores a password.
3. For each account in `config.json`: select it in Cal, open the transactions
   page by clicking inside the site (a reload sends Cal back to its default
   account), export, check every card in the file is one of that account's
   `cards` (the file's title always names your main account, so it can't be
   used), save as `cal-<label>-<date>.xlsx` in the account's folder. A card not
   on the list stops the run: a failed account switch, or a new card to add.
4. A notification says it's done, or why it stopped. Log and error screenshots:
   `%LOCALAPPDATA%\cal-fetch`.

Inbar's card (1320) is under her own Cal user, so it isn't in these files.

## Controlling it from the app

`helper.mjs` is a small local server that the personal app's import page talks
to ("📥 קבצים חדשים מכאל"):

- **⬇ הורד עכשיו מכאל** starts a run, shows what it's doing (waiting for your
  login, which account it's on), and has a stop button. When a run started
  there ends, its new files load into the preview by themselves.
- **⏰ הורדה אוטומטית** sets the schedule: on/off, weekdays, days of the month,
  time. Default: Sundays and the 9th, 09:00. A run that was due while the
  computer was off or asleep runs once when it's back.
- The last run: when, how many rows per account, or why it stopped.

The helper listens on 127.0.0.1:47811 only. Every request needs the token it
writes at startup to `.cal-fetch-token` in the personal cal-imports folder (the
first account's folder, or `controlFolder` in config.json); the app reads it
through the folder you picked, so another web page can't use the helper. The
joint app only lists files, it doesn't control downloads. State and log:
`%LOCALAPPDATA%\cal-fetch\helper-state.json`, `helper-log.txt`.

## Setup

```powershell
cd tools\cal-fetch
npm install
copy config.example.json config.json   # then fill in the accounts
node cal-fetch.mjs                     # a first run, by hand (optional)
powershell -ExecutionPolicy Bypass -File setup.ps1   # start the helper now and at every logon
```

`setup.ps1 -Remove` stops the helper and removes its task. Re-run `setup.ps1`
after changing `helper.mjs` or `config.json` so the helper restarts.
