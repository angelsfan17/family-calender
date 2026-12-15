# Family Wall Calendar — setup guide

A wall calendar for an iPad: a big week view (with a month view), both of your Google calendars color-coded, a photo wallpaper when nobody's using it, a dim night clock, and optional camera motion-wake.

You'll set up three free things. Plan on about 30–45 minutes the first time.

| Piece | What it does | Cost |
|---|---|---|
| **GitHub Pages** | Hosts the app (this folder) at a web address | Free |
| **Cloudflare Worker** | A tiny private "middleman" that fetches your calendars and keeps the private links secret | Free |
| **Your iPad** | Runs the app full screen from the Home Screen | — |

---

## How it fits together (and why)

```
iPad app  ──(access key)──▶  Cloudflare Worker  ──(secret links)──▶  Google Calendar
(public code,                (holds the secret                       (your two calendars)
 no secrets)                  links as "Secrets")
```

- **Why a middleman?** Browsers have a safety rule (called *CORS*) that stops a web page from reading Google's calendar feed directly. The Worker fetches it for the app.
- **Why does this keep the links private?** The website code on GitHub is public. Your private calendar links never go in it. They're stored as encrypted **Secrets** inside Cloudflare. The app only knows the Worker's address and an **access key** you type into the iPad, which is saved on that iPad only.

---

## Step 1 — Get your two private calendar links (Google)

Do this **once for each of you**, each signed into your own Google account, on a computer (it's hard to find on a phone).

1. Go to **calendar.google.com**.
2. Click the **gear ⚙️** (top right) → **Settings**.
3. On the left, under **Settings for my calendars**, click your calendar (usually your name).
4. Scroll down to **Integrate calendar**.
5. Copy the **Secret address in iCal format**. It's just below "Public address in iCal format", and its box looks blank until you click the eye 👁 or copy icon.
   - ✅ Right link: contains **`private-`** and ends in `basic.ics`.
   - ❌ Wrong link: the *Public* address (contains `/public/`). Google refuses it unless your calendar is public.
6. **Several calendars?** (e.g. personal + gym + a shared "Family" calendar you created) Copy the secret address of each one you **own**. They can all go in the same person's color (Step 2).

> 🔒 Treat this link like a password: anyone who has it can see that calendar. Don't email or post it. If it ever leaks, click **Reset** next to it and update the Worker (Step 2).
>
> **No "Secret address" option?** Check you picked a calendar under **Settings for *my* calendars** (calendars shared *with* you don't have one), and that you're on a computer, not the phone app. **Work and school accounts** usually have it switched off by the company, so use a personal `@gmail.com` calendar instead. Don't make a calendar *public* to get around this.

Keep both links handy (a note on your computer is fine for now). You'll paste them into Cloudflare next.

---

## Step 2 — Create the Cloudflare Worker (the middleman)

1. Sign up for free at **dash.cloudflare.com** (no credit card needed).
2. In the left menu, open **Compute (Workers)** → **Workers & Pages** → **Create** → **Create Worker** (choose the "Hello World" starter if asked).
3. Name it `wall-calendar` and click **Deploy**.
4. Click **Edit code**. Delete everything in the editor, then paste in the whole contents of [`worker/worker.js`](worker/worker.js) from this folder. Click **Deploy**.
5. Go back to the Worker → **Settings** → **Variables and Secrets** → **Add**. Add these, choosing type **Secret** for the first three:

   | Name | Type | Value |
   |---|---|---|
   | `CAL_1` | Secret | Your secret Google link(s) |
   | `CAL_2` | Secret | Your fiancé's secret Google link(s) |
   | `ACCESS_KEY` | Secret | A long made-up password, e.g. `maple-orbit-7731-teacup-harbor` (no spaces) |
   | `ALLOWED_ORIGINS` | Text | Your GitHub Pages address from Step 3, e.g. `https://yourname.github.io` (add this after Step 3) |

   Click **Deploy** / **Save** after adding them.
6. Copy your Worker's address. It looks like `https://wall-calendar.yourname.workers.dev`. Open it in a browser: you should see **"Wall calendar proxy is running ✅"**.

> **More than one calendar per person:** paste all of that person's links into the same secret, **separated by commas**, e.g.
> `https://calendar.google.com/…/private-aaa…/basic.ics, https://calendar.google.com/…/private-bbb…/basic.ics`
> They're combined and shown in that person's color. If the same event is on two of them, it shows once.
>
> **A separate color** (say, a shared "Family" calendar): add `CAL_3` here and tap **+ Add calendar** in the app.
>
> **Updating an old Worker:** if you set up the Worker before this feature, paste the new [`worker/worker.js`](worker/worker.js) into **Edit code** again and click **Deploy**. Your secrets stay as they are.

---

## Step 3 — Put the app on GitHub Pages (free hosting)

1. Sign up at **github.com** (free).
2. Click **+** (top right) → **New repository**. Name it `family-calendar`, choose **Public**, then click **Create repository**.
3. On the new repo page, click **uploading an existing file**.
4. Open this `family-wall-calendar` folder on your computer, select **everything inside it** (`index.html`, `css`, `js`, `photos`, `icons`, `worker`, `manifest.webmanifest`, `README.md`), and drag it all into the browser. Don't drag the outer folder itself. Click **Commit changes**.
5. Go to the repo's **Settings** → **Pages**. Under **Source** choose **Deploy from a branch**, pick branch **main** and folder **/ (root)**, then click **Save**.
6. Wait 1–2 minutes and refresh that page. It will show your site address, e.g. `https://yourname.github.io/family-calendar/`.
7. Now go back to Cloudflare and add `ALLOWED_ORIGINS` = `https://yourname.github.io` (just the first part, with no `/family-calendar`).

> ⚠️ Free GitHub Pages sites are **public**: anyone who guesses the address can open it. That's OK because the code has no secrets (without your access key it only shows sample events). But **any photos you put in the `photos` folder are public too.** Only use photos you'd be fine with a stranger seeing, like landscapes or pets. (A later version could serve private photos through the Worker.)

---

## Step 4 — Add your own wallpaper photos

1. Pick some landscape photos. Shrink them to about **2000 pixels wide** (under ~1 MB each) so they load quickly. On a Mac: open in Preview → **Tools → Adjust Size**.
2. In your GitHub repo, open the `photos` folder → **Add file → Upload files** → drop them in → **Commit changes**.
3. Still in `photos`, click `photos.json` → the **pencil ✏️** to edit. List your file names exactly as they're spelled (capital letters matter):
   ```json
   {
     "photos": [
       "beach.jpg",
       "hike-2025.jpg",
       "dog.jpg"
     ]
   }
   ```
   Keep the quotes and commas as shown (no comma after the last one). Click **Commit changes**. You can delete the `sample-…svg` files if you like.

---

## Step 5 — Set up the iPad

**Install the app**
1. On the iPad, open **Safari** and go to your GitHub Pages address.
2. Tap the **Share** button → **Add to Home Screen** → **Add**.
3. Open it from the new **Calendar** icon (not from Safari). It runs full screen this way.

**Connect your calendars (in the app)**
1. Tap **☰** (top right), then **⚙︎ Settings**.
2. **Proxy address**: your Worker address from Step 2.
3. **Access key**: the same `ACCESS_KEY` you made up.
4. Set the names and colors for calendar 1 and 2.
5. Tap **Test connection**. You should see two ✅ (with several links per person it also says e.g. "3 of 3 links working"). If not, see Troubleshooting below.
6. Under **Weather**, type your city, tap **Find**, and check the match.
7. Tap **Save**.

**iPad settings for a wall display** (in the iPad's **Settings** app)
- **Display & Brightness → Auto-Lock → Never**, so the screen doesn't turn off.
- **Accessibility → Display & Text Size → Auto-Brightness → On**. It dims the screen in a dark room, which helps at night.
- **Accessibility → Guided Access → On** (set a passcode, and set **Display Auto-Lock** to **Never**). Then open the calendar and **triple-click** the top (or Home) button → **Start**. This locks the iPad to the calendar so nobody swipes out of it. Triple-click again and enter the passcode to exit.
- **Focus → Do Not Disturb**: turn it on (or schedule it) so notifications don't pop up over the calendar.
- **The status bar** (time, battery and camera dot at the very top) can't be hidden by a web app. See "The status bar at the top" below.
- **Battery**: keep it plugged in. If you have **Battery → Charging** options (like an 80% limit or Optimized Charging), turn them on to protect the battery.

---

## Using it

**The ☰ Menu (top right) has everything in one place:** add an event, note, dinner, grocery item, timer or countdown; switch views; see the forecast, chores, groceries, dinners, birthdays and photos; show the wallpaper or night screen; find the phone page addresses; open Settings; and read a short **How to use**. Settings now live in the menu too, so wherever this guide says **⚙︎**, tap **☰ → ⚙︎ Settings**. Settings has a list of sections on the left: tap one to jump straight to it.

- **Tap an event** to see details (time, place, notes).
- **Swipe left/right** or use **‹ ›** to move back and forward. **↩ Today** jumps back.
- **Tap a name** under the clock to hide or show that person's events.
- **Month view**: tap a day to open it in the Day view.
- After a few minutes without a touch, it fades to the **photo wallpaper**. **Tap** anywhere to come back. It returns to this week automatically.
- Between **10pm and 6am** it switches to a **near-black night clock**. A tap wakes it for a minute.
- Calendars refresh every 10 minutes. The line under the clock shows the last update or any problem.

### Sticky notes 📝
- Tap **＋ Note** (under the clock). Draw with the Apple Pencil (or a finger), or type in the box underneath. Pick a paper color and pen color, then tap **Done**. **Undo** removes the last stroke.
- **Drag** a note anywhere on the calendar. **Tap** it to edit, or to delete it (tap **Delete** twice).
- **📝 Hide notes** clears them out of the way. Tap it again to bring them back.
- The newest notes also show on the wallpaper.
- Once you've used the Pencil, the drawing screen ignores your palm resting on the glass.

**Connect a phone (easiest):** on the wall, tap **☰ → 📱 Connect a phone → Show connect code**. Open the phone's **Camera**, point it at the code, and tap the link. That phone is connected for notes, chores, photos, events and food, with nothing to type. Before tapping **Done**, you can tap **Share → Add to Home Screen** to get an icon. (The code holds your access key, so only show it to family. It hides itself after 2 minutes.)

**Or by hand:** open your site address with `notes.html` on the end, e.g. `https://yourname.github.io/family-calendar/notes.html`, tap ⚙︎ and enter the same proxy address and access key. Notes you add there appear on the wall within about 30 seconds, and the other way round.

#### One-time setup: the notes database (free)
Notes sync through your Worker into a free Cloudflare **D1** database. Until it's set up, notes still work but stay on the iPad.
1. In Cloudflare, open **Storage & Databases → D1 SQL Database → Create**. Name it `wall-calendar-notes` and click **Create**.
2. Open **Workers & Pages → wall-calendar → Settings → Bindings → Add → D1 database**.
3. **Variable name:** `DB` (exactly that). **Database:** `wall-calendar-notes`. Save, then click **Deploy**.
4. Make sure the Worker has the newest code: **Edit code**, paste in the latest [`worker/worker.js`](worker/worker.js), then **Deploy**.
5. On the iPad: **⚙︎ → Sticky notes** should say "Notes sync with your phones ✅".

The Worker creates the notes table by itself, so there's no database code to write.

### Adding calendars in the app 🔗
You can add more calendars without going into Cloudflare: **⚙︎ → Calendars → ＋ Add a calendar link**. Give it a name and color, paste its iCal link, then tap **Add calendar**. It shows up in the row of names under the clock, and you can tap the name to hide it.
- **Works with any calendar that has an iCal link:** a shared Google "Family" calendar (use its **Secret address in iCal format**), holidays, school calendars or sports schedules. On other sites, look for "iCal", "ICS", "subscribe" or "add to calendar", and copy that link.
- **The link stays private.** It's kept in your Cloudflare database, behind your access key, and never in the public code.
- **To remove one:** tap ✕ next to it, then **Remove?**. To rename it or change its color, just edit it in the list.
- Your original calendars (CAL_1, CAL_2 in Cloudflare) keep working exactly as before.

### Adding events 📅
Tap **＋ Event** (in the row under the clock) to put something on the wall that isn't in Google: "Dinner at Mom's", a birthday, soccer practice.
- **Pick:** a date, a time (or All day), who it's for (anyone from your People list, or **Family**), and whether it **repeats every week** or **every year**. Where is optional.
- **Several days:** tap **📅 Several days** and pick the **Last day** (a trip, a conference, Grandma visiting). With a time, it starts at the start time on the first day and ends at the end time on the last day. Events over several days can't repeat.
- **Reminders ⏰:** under **Remind me**, pick when (10 min before, 1 hour before, the day before at 6pm…). At that time the wall wakes up, chimes and shows the reminder in the bottom corner, and says it out loud. Tap **OK** to clear it. For events saved to Google, Google Calendar also sends an alert to that person's phone. (The wall can only make sound after someone has tapped it once since it was last opened.)
- **To change or delete one:** tap it on the calendar, then **✏️ Edit event**. Delete needs two taps.
- **On your phones:** open your site address with `events.html` on the end (or tap **📅 Events** on the notes, chores or photos page). You'll see the next 30 days and can add or edit events.
- Without the extra setup below, these events are only on the wall and your phones. With **two-way Google sync** set up, you can choose **Save to: Google** and they go into your real Google Calendar.

### Two-way Google sync 🔁 (optional, about 10 minutes per person)
Once this is set up, events you add on the wall or a phone can go **straight into your Google Calendar**. You can also **edit or delete Google events from the wall**.

**How it works:** each person adds a small helper script to their own Google account. The script can only touch their calendar, and only when the Worker sends the right password. Your Google password and private links never leave Google or Cloudflare.

**Step A — make up a password (once).** Make a long random password, for example by mashing the keyboard for 30+ characters. In Cloudflare, open your Worker → **Settings → Variables and Secrets → Add**. Choose type **Secret**, name it `GCAL_KEY`, paste the password and save. (This is different from your ACCESS_KEY.)

**Step B — each person, in their own Google account:**
1. Go to [script.google.com](https://script.google.com) → **New project**.
2. Delete the sample code. Open [`google/calendar-helper.gs`](google/calendar-helper.gs) from this folder, copy all of it, and paste it in.
3. Near the top, replace `PASTE-THE-SAME-PASSWORD-AS-GCAL_KEY-HERE` with the password from Step A (keep the quotes). Click 💾 **Save**.
4. Click **Deploy → New deployment**. Click the ⚙︎ next to "Select type" and choose **Web app**. Set **Execute as: Me** and **Who has access: Anyone**, then click **Deploy**.
5. Google asks you to **Authorize access**. Pick your account. You'll see "Google hasn't verified this app": that's normal for your own script. Click **Advanced → Go to (your project) (unsafe) → Allow**. It only gets access to your calendar.
6. Copy the **Web app URL** (it ends in `/exec`).
7. In Cloudflare, add another **Secret**: name it `GCAL_1` if this person's calendar is `CAL_1`, `GCAL_2` for `CAL_2`, and so on. Paste the URL and save.

**Step C — update the Worker:** paste the newest `worker/worker.js` into Cloudflare and click **Deploy**.

**Using it:**
- **＋ Event** now has a **Save to** row. Picking a person whose Google calendar is set up selects **Google · their name** for you. You can still pick **📱 Just this calendar app** instead.
- The event shows on the wall right away. Google's calendar feed can take a few minutes to catch up, so the wall keeps a temporary copy until it does.
- **To change or delete a Google event:** tap it on the wall, then **✏️ Edit or delete**. Repeating events have to be changed in Google Calendar itself. Reminders you set on the wall go to Google too.
- It works on the phone Events page too.

**If it doesn't work:** open ☰ → ⚙︎ Settings and tap **Test connection**. A line for each Google calendar says ✅ or what to fix. The most common fixes:
- *"Google wants a sign-in"*: "Who has access" must be **Anyone**, not "Anyone with a Google account". Change it under **Deploy → Manage deployments → ✏️**, pick **Version: New version**, then **Deploy**.
- *"hasn't been given permission"*: in script.google.com, choose **doGet** in the menu next to ▶ Run, click **Run** and allow access.
- *Can't delete or edit an event:* events someone else invited you to can only be changed by the person who made them, and calendars shared with you as "view only" can't be changed either. Events in any of your own calendars work.
- After any change in script.google.com, deploy a **New version**. Otherwise Google keeps running the old one.

**Good to know:**
- The helper writes to the person's **main** Google calendar. To use another of their calendars, paste its Calendar ID into `CALENDAR_ID` in the script (Google Calendar → Settings → that calendar → Integrate calendar), then **Deploy → Manage deployments → ✏️ → Version: New version → Deploy**. Do the same "new version" step any time you change the script; the URL stays the same.
- A work or school Google account may not allow this. Personal Gmail accounts do.
- Keep the Web app URL and the password private, like your calendar links. If one leaks, change `GCAL_KEY` in Cloudflare and in each script (and deploy a new version).
- Want to turn it off? Delete the `GCAL_` secrets in Cloudflare. To remove it fully, delete the project in script.google.com.

### Photos from your phones 📸
Add photos to the wallpaper slideshow straight from your phones.
- **On a phone:** open your site address with `photos.html` on the end (or tap **📸 Photos** at the top of the notes or chores page), tap **＋** and pick photos. They show up on the wall within about a minute, and a new photo is shown next.
- **On the iPad:** **⚙︎ → Wallpaper mode → ＋ Add photos from this iPad**.
- **To delete one:** on a phone, tap the photo, then **Delete** twice. Or, on the iPad, go to **⚙︎ → Wallpaper → 🖼️ See all photos**, tap 🗑️ on a photo, then tap **Delete?** to confirm. Photos in the GitHub `photos` folder show there too, but you delete those on GitHub.
- **Which photos the slideshow uses:** **⚙︎ → Wallpaper mode → Photos to show**: both the `photos` folder and your phones, only phones, or only the folder. Pick **Only photos from phones** to hide the sample pictures.
- **They're private.** Unlike pictures in the GitHub `photos` folder, which anyone can see, these are stored in your Cloudflare database and can only be loaded with your access key.
- **They're shrunk before uploading** (to about 300 KB each), so the free database holds thousands. The iPad keeps its own copy of each photo, so the slideshow keeps working if the internet drops.
- Nothing new to set up in Cloudflare: photos use the same database as notes and chores. Just make sure the Worker has the newest code.

### Chores ✅
The **Today's chores** panel sits beside the calendar.
- **Tap a chore** to check it off, and tap again to undo. Chores for **Anyone** ask "Who did it?" so the right person gets the stars.
- **✏️ (top of the panel)** opens the chore list: add, edit or delete chores, and manage **People**. Your calendar names are added automatically the first time, and you can add more (kids, roommates) with their own colors. If you remove a person, their chores move to Anyone.
- **Each chore has:** a name (emoji welcome), who it's for, how it repeats (**Every day**, **Some days** like Mon & Thu, or **Once** on a date), and 1–3 ⭐.
- **Check-offs reset each day.** A one-time chore that's missed stays on the list as **overdue** until it's done.
- **This week** at the bottom totals everyone's stars, with a 👑 for the leader. It starts over each week (using your "week starts on" setting).
- **The wallpaper** shows "✅ 3 chores left today", or 🎉 when they're all done.
- **To hide the panel:** turn off **⚙︎ → Chores → Show the chores panel**.

**On your phones:** open your site address with `chores.html` on the end (or tap **✅ Chores** at the top of the notes page). Check off, add and edit chores from there. Chores use the same database as sticky notes, so there's nothing new to set up in Cloudflare. Just make sure the Worker has the newest code.

### Groceries 🛒
The side panel has two tabs: **Chores** and **Groceries**. Type an item and tap **+**. To add several at once, separate them with commas ("milk, eggs, bread"). Tap an item to check it off, and tap **Clear checked** when you're done shopping. Checked items also clear themselves after 2 days. The number on the tab shows how many items are still to buy.

On your phone, open **🛒 Food** (or your site address with `food.html` on the end). It's the same list, so you can check things off in the store while someone at home adds more. It uses the same database as the notes, so there's nothing new to set up.

### Meal plan 🍽️
At the bottom of each day in the week view there's a **＋ Dinner** button. Tap it, type the meal (or tap one you've had recently), and tap Save. Tonight's dinner also shows on the wallpaper. The phone **🛒 Food** page lists this week's dinners, and you can tap any day there to change it.

### Morning read-out 🔊
Tap **🔊** in the top bar and the iPad reads today aloud: weather, what's left on the calendar, tonight's dinner, chores left, the grocery count and your next countdown. A card shows the same words, and tapping the card stops it.

To have it read out automatically (for example at 7:00 on weekdays), turn it on in **⚙︎ → Morning read-out**. You can pick a voice there too, and **Read it now** plays a test. Make sure the iPad's volume is up and the side switch or Control Center isn't muting it.

One iPad rule to know: a web app may only speak after someone has touched the screen at least once since it opened. Normally that's fine, because the app stays open for days. If the iPad restarted or the app reloaded overnight and nobody has touched it since, the automatic read-out waits until someone taps the screen. The 🔊 button always works.

### Kitchen timers ⏲️
Tap **☰ → Timer**. Pick a label (Pasta, Oven, Laundry…) or type your own, choose the time, and tap **Start**. Timers float at the bottom left, over the calendar and the wallpaper, and several can run at once. Tap **+1** to add a minute or **✕** to stop one, and tap **＋ ⏲️** for another. When a timer finishes, the screen wakes up, the timer turns red, a chime plays every few seconds and the iPad says "Pasta timer is done". Tap **OK** to stop it, or **+1 min** for more time. Timers live on the iPad only, and they keep going if the app reloads.

The chime needs the iPad's volume up and the side switch or Control Center not on mute. Like the read-out, sound only works after someone has touched the screen since the app opened. If you start a timer by tapping, that's already done.

### Forecast 🌤️
Tap the weather in the top bar (or **☰ → Forecast**) to see the next 12 hours, the 5-day forecast with highs, lows and chance of rain, and today's sunrise and sunset.

### Four ways to see the calendar
The buttons at the top switch views. **‹ ›** move back and forward, and **↩ Today** brings you back.
- **Day:** one day, hour by hour, with a line at the current time. Events at the same time sit side by side. On the right you'll see the weather, all-day events, dinner and a peek at tomorrow. Tap an empty hour to add an event at that time.
- **Week:** the usual 7 days. Tap a day's name to open it in the Day view.
- **Month:** tap any day to open it in the Day view.
- **List:** the next 2 weeks as an easy-to-read list, including dinners.

Pick the view the calendar starts in under **⚙︎ → Display → Start in**.

### Birthday reminders 🎂
Any event with "birthday", "bday" or "anniversary" in its name gets a reminder up to a week ahead. That works for events in your Google calendars and ones added in the app (choose **Every year** for those). The reminder shows as a pink chip under the top bar, on the wallpaper and in the morning read-out. Tap the chip to add "Birthday card for Mom" to the grocery list in one tap. You can change how far ahead it reminds you, or turn it off, in **⚙︎ → Display**.

### Seasonal look 🎄
The colors and little decorations change through the year on their own. You'll see snowflakes and trees for Christmas, confetti for New Year, hearts for Valentine's, shamrocks, Easter chicks, spring flowers, summer suns, fireworks for the Fourth of July, fall leaves, Halloween pumpkins and Thanksgiving turkeys. The wallpaper gets slowly falling decorations. In **⚙︎ → Display → Seasonal look** you can turn it off, or pick one to try out (set it back to **Automatic** afterwards).

### Countdowns 💍
In **⚙︎ → Countdowns**, give each one a name (emoji welcome) and a date. "Our wedding 💍" is already there, waiting for a date. The nearest countdown shows under the clock ("**142** days until Our wedding 💍"), and the next two show on the wallpaper. On the day it says "🎉 … is today!". Past dates disappear by themselves.

### Motion wake (optional)
In **⚙︎ → Motion wake**, turn it on. The iPad will ask for camera permission: tap **Allow**. Wave your hand: the meter should jump past the red line and show "👋 Motion detected!". Adjust **Sensitivity** if it triggers too easily (or not enough).

- 🔒 The camera image never leaves the iPad and is never saved. The app only compares tiny 48×36-pixel gray snapshots to see if anything changed.
- iPads show a **green dot** while the camera is on. That's normal.
- iOS may ask for camera permission again after the app is closed or the iPad restarts.
- By default it doesn't wake the screen at night. There's a checkbox for that.

### A note on night mode
A web app can't change the iPad's real screen brightness, so night mode shows black pixels, and the backlight still glows faintly. Auto-Brightness (above) helps a lot. You can also lower brightness by hand in Control Center.

---

## The status bar at the top
iPadOS always shows its status bar over Home Screen web apps, and websites aren't allowed to hide it. What helps:
- **Light theme:** the status bar text is white, so on the light background it nearly disappears.
- **The green camera dot** is an iPadOS privacy light that appears whenever the camera is in use, so it shows while **motion wake** is on. It can't be hidden; turn motion wake off if it bothers you.
- **Fully hiding it** needs a "kiosk" browser app from the App Store instead of the Home Screen icon. Search the App Store for "kiosk browser", open your site address in one, and check its settings for a "hide status bar" option.

## Updating the app later
Upload the changed files to GitHub. To replace a file inside a folder (like `js/app.js`), click into that folder first, then **Add file → Upload files**, then **Commit changes**.

**The iPad updates itself.** Every 5 minutes it checks GitHub for changes. When it finds one, it waits until nobody's using the screen (wallpaper, night mode, or a minute without touches), then reloads. If it was showing the wallpaper, it goes straight back to it. Uploading new wallpaper photos (and updating `photos.json`) counts as an update too.

Want it right away? Tap **⚙︎ → Check for updates now**. You can turn automatic updates off in **⚙︎ → App**.

> If motion wake is on, iOS may ask for camera permission again after an update reloads the app. Tap **Allow** once and it carries on.

## Troubleshooting

| What you see | What to do |
|---|---|
| "Showing sample events" | The Proxy address in ⚙︎ is empty. Fill it in and Save. |
| ❌ wrong proxy address | It should look like `https://wall-calendar.yourname.workers.dev` with nothing after `.workers.dev`. |
| ❌ wrong access key | The key in the app must exactly match `ACCESS_KEY` in Cloudflare (watch for extra spaces). |
| ❌ no secret named exactly CAL_2 | Add the `CAL_2` secret in Cloudflare (capitals, underscore, number) and Deploy. |
| ❌ can't reach the proxy | Check the Worker address (starts with `https://`). Also check `ALLOWED_ORIGINS` is exactly `https://yourname.github.io`, or delete that variable to allow any site. |
| ❌ Google rejected the link (404 or 401) | You probably copied the *Public* address. Copy the **Secret** one (contains `private-`) and update the secret in Cloudflare (Step 1). It also happens if the link was reset. |
| ⚠️ link 2: Google returned 404 | That person has several links and one of them is bad. Count along the commas in that secret to find which one, then replace it. The others still show meanwhile. |
| A new event is missing | Wait up to 10 minutes (Google's feed can occasionally lag a bit longer), or tap ⚙︎ → Reload app to refresh right away. |
| Wallpaper shows a purple gradient | No photos found: check the names in `photos.json` match your files exactly. |
| Screen turns off | Set Auto-Lock to Never (and Guided Access → Display Auto-Lock → Never). |

---

## What's in this folder

| File | What it is |
|---|---|
| `index.html` | The page itself |
| `css/style.css` | Colors, sizes, layout |
| `js/app.js` | The app: views, wallpaper, night mode, motion, settings |
| `js/ical.js` | Reads calendar (.ics) files, including repeating events |
| `js/demo.js` | Sample events shown before you connect calendars |
| `js/sync.js` | Syncs notes and chores through your Worker |
| `js/notes.js` | Sticky notes: drawing and the note editor |
| `js/chores.js` | Chores: today's list, check-offs, stars, chore editor, people |
| `notes.html`, `js/notes-page.js` | The phone page for sticky notes |
| `chores.html`, `js/chores-page.js` | The phone page for chores |
| `js/photos.js` | Photos from your phones: shrinking, uploading, keeping a copy on the device |
| `photos.html`, `js/photos-page.js` | The phone page for photos |
| `js/events.js` | Events added on the wall or a phone: the form, repeats, showing them |
| `events.html`, `js/events-page.js` | The phone page for events |
| `google/calendar-helper.gs` | The helper script for two-way Google sync (each person pastes it into script.google.com) |
| `food.html`, `js/food-page.js` | The phone page for dinners and groceries |
| `js/food.js` | Groceries and the meal plan (shared by the wall and phones) |
| `photos/` | Wallpaper photos + `photos.json` list |
| `worker/worker.js` | Code you paste into Cloudflare: calendars, notes, chores, photos and events (no secrets in it) |
| `manifest.webmanifest`, `icons/` | Home Screen icon and full-screen settings |

Settings and the last-downloaded calendars are saved on the iPad only (in the browser's storage), so the calendar still shows if the internet drops for a while.
