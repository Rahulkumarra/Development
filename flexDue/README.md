# FlexDue

Gym fees, members and complaints. Made with Bun and SQLite. No packages to install.

## Run

    bun server.js

Open http://localhost:3000. The first time, the terminal shows a **setup code**.
Use it to create the trainer account. Then add members in the Members tab.
Give each member their phone number and password to log in.

## Open on a phone (same Wi-Fi)

Find your computer's IP address (for example 192.168.1.5) and open
http://192.168.1.5:3000 on the phone. Allow Bun in the firewall if asked.

## Settings (optional)

A `.env` file next to `server.js`:

    PORT=3000
    GYM_TIMEZONE=Asia/Kolkata

## How due dates work

- The fee is monthly. The due day stays the same even if a member pays late.
- A member who joined on the 31st is due on the last day of shorter months.
- "I received the first month's fee today" adds that money to the history.
- "Remind" opens WhatsApp with a ready message. You press send.
- Members see a warning 3, 2 and 1 days before, on the due day, and when overdue.

## Your data

Everything is in `flexdue.db` (plus `-wal` / `-shm` files if present).
Stop the server, then copy the file to back it up. Do this often.

## Before putting it online

Use a host with HTTPS and a disk that keeps files after restarts.
Never share `flexdue.db`.
