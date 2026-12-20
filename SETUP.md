# Targitrage on your phone: setup

The phone app shows your profit, sales, items (inventory) and receipts. You can add receipts from a photo, a screenshot or by scanning barcodes, and everything stays in sync with the Targitrage extension on your computer. The data goes through a hidden folder in **your own Google Drive** that only this app can see; it doesn't show up in your Drive and nobody else can read it.

You do this setup once. It takes about 15 minutes, in three parts.

---

## Part 1: Put the phone app online (GitHub Pages, free)

1. Go to **github.com** and create a free account (or sign in).
2. Click **+** (top right) → **New repository**. Name it `targitrage`, choose **Public**, then click **Create repository**.
   - Public only means the app's code is visible. Your data is never in it: it lives in your Google Drive.
3. On the new repository page, click **uploading an existing file**. Drag in **everything inside** the `Targitrage_Phone` folder from the zip (the files and the `icons` folder, not the folder itself). Click **Commit changes**.
4. Go to **Settings** → **Pages**. Under **Branch**, pick `main` and `/ (root)`, then click **Save**.
5. After a minute the page shows your app's address, like `https://YOURNAME.github.io/targitrage/`. Write it down.

## Part 2: Create your Google sign-in key (Google Cloud, free)

This lets the extension and the phone app use your Google Drive.

1. Go to **console.cloud.google.com** and sign in with the Google account you want the data stored in.
2. At the top, click the project picker → **New project**. Name it `Targitrage` and click **Create**, then make sure it's selected.
3. Search for **Google Drive API** in the top search bar, open it, and click **Enable**.
4. Open the menu → **Google Auth Platform** (on some accounts it's called **APIs & Services → OAuth consent screen**) and click **Get started**:
   - App name: `Targitrage`. Support email: your email.
   - Audience: **External**.
   - Contact email: your email. Agree, then **Create**.
5. Go to **Audience** → **Test users** → **Add users**, add your own Gmail address, then **Save**.
6. Go to **Data access** → **Add or remove scopes**. Search `drive.appdata`, tick `.../auth/drive.appdata` ("See, create, and delete its own configuration data in your Google Drive"), click **Update**, then **Save**.
7. Go to **Clients** → **Create client**:
   - Application type: **Web application**. Name: `Targitrage`.
   - **Authorized JavaScript origins** → Add URI: `https://YOURNAME.github.io` (your GitHub address from Part 1, **without** `/targitrage/`).
   - **Authorized redirect URIs** → Add URI: the address shown in the extension. To find it, open Targitrage → 🧾 Receipts → **📱 Phone sync** and click **Copy** next to "Redirect URL". It looks like `https://abcdefghijklmnop.chromiumapp.org/`.
   - Click **Create** and copy the **Client ID** (it ends in `.apps.googleusercontent.com`).

## Part 3: Turn it on

**On the computer**
1. In Targitrage → 🧾 Receipts, click **📱 Phone sync**.
2. Paste the **Client ID** and click **Sign in & sync**. Pick your Google account.
   - Google says "Google hasn't verified this app". That's expected, because it's your own app. Click **Continue**.
3. The button changes to **📱 Synced**. Your receipts and sales are now in your Drive.

**On the phone**
1. Open your app address (`https://YOURNAME.github.io/targitrage/`) in **Safari** (iPhone) or **Chrome** (Android).
2. Add it to your home screen:
   - iPhone: **Share → Add to Home Screen**.
   - Android: **⋮ → Add to Home screen / Install app**.
3. Open it from the home screen. Go to **Add → Sync settings**, paste the same **Client ID**, tap **Save & sign in**, and use the **same Google account**.
4. Your receipts and sales come in, with the same profit numbers as on the computer.

---

## Using it

- **Sync button (top right)**
  - ✓ means synced.
  - **Tap to sync** means Google asks web apps to sign in again after an hour. One tap does it.
  - Changes you make on the phone are saved on the phone right away and go up at the next sync.
- **The computer** syncs by itself: 20 seconds after a change, every 15 minutes, and when you open the dashboard.
- **Profit**: pick a month at the top; tap a month in *By month* to see its orders.
- **Items**: tap an item for its profit summary, lowest prices (break-even and your target, with shipping) and its receipts.
- **Add**:
  - **Photo of a paper receipt**: lay it flat in good light and fill the frame. The text is read **on the phone** (the reader downloads once, about 10 MB). Always check the form before saving.
  - **Screenshot of an online order**: works best with the order page or confirmation email showing the items and prices.
  - **Scan item barcodes**: each scan adds the item. Scanning it again adds one more. Items you've bought before fill in their name, SKU and price.
  - **Scan a barcode to find an item**: shows what you paid, how many are left and its profit.
  - **Upload a sales report**: Amazon, Walmart or eBay *transaction* reports. Upload other report types on the computer.
- **SKU**: type your SKU on a receipt item and it's also set on items with the exact same title on your other receipts, the same as on the computer.

## Good to know

- **If you edit the same receipt on both devices before they sync**, the device that syncs last wins. Everything else merges item by item, including SKU links and typed costs.
- **These stay on the computer**: scanning store search pages, SellerAmp/Walmart/Costco lookups, and reading Gmail or Thunderbird. They need your desktop browser and logins.
- **Weekly sign-in**: while the Google project is in *Testing*, Google may ask you to approve sign-in again about once a week. To stop that, go to **Google Auth Platform → Audience → Publish app**. The "unverified app" screen still shows, but you can always continue.
- **Turning it off**: 📱 Phone sync → **Turn off** (computer), or **Add → Sync settings → Remove data from this phone**. Neither one deletes anything in Drive.
