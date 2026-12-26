# ⚡ Live phone: setup (once, about 15 minutes)

When it's set up, the phone app's **⚡ Live** tab shows, within a second of Targitrage finding it:

- scan status, with buttons to **scan your saved links, pause, resume, stop, refresh Target prices, and rescan Amazon/Walmart**
- 🔔 **price changes**, biggest drops first, with Clear and "Clear these, show next"
- 💲 **deals**: your best 600 results with cost, Amazon/Walmart price, profit and ROI. It has search, a category picker, "in stock at my store", and a 👁 Watch button.
- 🎯 **Costco items at or under your buy price**

It also sends **phone alerts, even with the app closed**, for big price drops, 🎯 Ready to buy, and 🎯 Costco hits.

The data goes through **your own free Firebase database**, which only your Google account can read.

**Before you start:** Drive phone sync should already work (you have a Google client ID). Live uses the same client ID.

---

## 1. Create the Firebase project (free)

1. Go to **console.firebase.google.com** and click **Create a project** (or "Add project").
2. Pick your **existing Google Cloud project**, the one that has your Google client ID. That way the sign-in you already use is trusted. Turn off Google Analytics (not needed) and finish.
3. You stay on the free **Spark** plan. Don't upgrade. The free plan simply stops if a limit is ever reached, so it can never charge you.

## 2. Turn on Google sign-in

1. In the left menu, open **Security → Authentication** (or **Authentication** under Project shortcuts), then **Get started → Sign-in method → Google**.
2. Click **Enable**, pick your support email, and click **Save**.
3. Only if your client ID lives in a *different* Google Cloud project: open the Google provider again and add the client ID under **Safelist client IDs from external projects**.

## 3. Create the database

1. In the left menu, open **Databases & Storage → Realtime Database** (or type "Realtime Database" in **Search for products**). Click **Create Database**, pick **United States**, then **Start in locked mode**.
2. Copy the database address at the top. It looks like `https://your-project-default-rtdb.firebaseio.com` (or ends in `firebasedatabase.app`).
3. Open the **Rules** tab and replace everything with the rules below. Put **your Gmail address** in both places, then click **Publish**:

```json
{
  "rules": {
    "tt": {
      ".read":  "auth != null && auth.token.email_verified == true && auth.token.email == 'YOU@gmail.com'",
      ".write": "auth != null && auth.token.email_verified == true && auth.token.email == 'YOU@gmail.com'"
    }
  }
}
```

With these rules, nobody else can read or write it, even someone who knows the address.

## 4. Get the web API key

1. Click the **gear → Project settings → General**. Under **Your apps**, click **</>** (web app), give it any nickname, and click **Register app**. Skip Firebase Hosting.
2. Copy the value of `apiKey` (starts with `AIza…`). It's not a password: it only says which project to talk to, and the rules above do the protecting.

## 5. Google Cloud: allow your email to be shared with Firebase

1. Go to **console.cloud.google.com → APIs & Services → OAuth consent screen** (or "Google Auth Platform → Data access").
2. Make sure the scopes include **email** and **openid** (non-sensitive) next to the Drive app-data one you already have.
3. Go to **Credentials → your client ID**. **Authorized JavaScript origins** must include the address of your phone app, e.g. `https://targitrage.pages.dev`. The redirect URL from Targitrage should already be there from Drive sync.

## 6. Turn it on in Targitrage (computer)

1. Open Targitrage and click **📱 Phone** in the top row.
2. Paste the **database address**, the **web API key**, and your **Google client ID**.
3. Click **Sign in with Google & turn on** and approve. The button turns green and reads **📱 Live**.
4. Click **Copy phone setup code** and send it to your phone (text it to yourself, email it, etc.). It holds those three settings, no password.

## 7. Put the phone app online (free) and open it

Skip this if your phone app already has a web address.

1. Go to **dash.cloudflare.com → Workers & Pages → Create → Pages → Upload assets**.
2. Name it (e.g. `targitrage`) and drag in the **Targitrage_Phone** folder. Click **Deploy**. You get `https://targitrage.pages.dev`. Add that address in step 5 if you haven't.
3. Open it on your phone. **iPhone:** Share → **Add to Home Screen**, then always open it from the Home Screen icon (iPhone only sends alerts to Home Screen apps). **Android:** Chrome menu → **Install app**.

## 8. Connect the phone

1. In the app, tap **⚡ Live** and paste the setup code.
2. Tap **Save & sign in with Google**.
3. Tap **Turn on alerts** and allow notifications.
4. On the computer, open **📱 Phone** and click **Send a test alert**. It should pop up on the phone.

---

## Good to know

- **The computer must be on with Chrome open.** The phone shows "Computer offline" when it isn't. Commands you send meanwhile wait up to 30 minutes and run when it's back.
- If the Targitrage page is closed, a command from the phone opens it in a background tab (within about a minute) and runs.
- **Choosing alerts:** on the computer, **📱 Phone** lets you pick price drops (and the smallest % that counts, 10% by default), 🎯 Ready to buy, and 🎯 Costco hits. Alerts are grouped: at most one every 30 seconds.
- **Signing out:** on the phone, **⚡ Live → Live settings / sign out**. On the computer, **📱 Phone → Turn off**.
- **Free plan limits** (100 connections at once, about 10 GB downloaded a month) are far above what this uses. Only changed rows are sent.
