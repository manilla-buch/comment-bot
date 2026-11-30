# Comment Bot setup guide

When someone comments your keyword on an Instagram post, Comment Bot replies to their comment and sends them a DM with your link. It runs on Cloudflare's free plan, so it works with your computer off and costs nothing.

Setup takes about 30 minutes. You only do it once.

## What it does

- Replies publicly to the comment, with a different reply each time.
- Sends one DM with a button to your link, with different wording each time.
- Works with several keywords, each with its own link.
- Counts comments, DMs and link clicks.

It sends one message per comment. It can't do multi-step chats, "follow me first" checks or follow-up messages, because Meta only allows those for apps that pass App Review.

## Before you start

You need:

1. An Instagram **professional account** (Business or Creator). Switch in the Instagram app under Settings, Account type and tools.
2. A **Facebook Page** linked to that Instagram account. Link it in Instagram under Settings, Accounts Centre, or from the Page's settings on Facebook.
3. A **privacy policy** page on your website. Meta asks for one before the bot can go live. Add a line saying you use automatic Instagram replies, and how people can ask you to delete their data.
4. A free Cloudflare account and a free GitHub account. If you've never heard of them, that's fine, see below.

### Never used Cloudflare or GitHub?

You don't need to know how either works. You make an account on each, and the setup does the rest.

- **Cloudflare** is the company whose computers run your bot, so it keeps working when your own computer is off. Its free plan is plenty for this, and you don't need a card.
  1. Go to **dash.cloudflare.com/sign-up**.
  2. Enter your email, make up a password, and click **Sign up**.
  3. Open the email from Cloudflare and click the link to confirm your address.
  4. If Cloudflare asks what you want to build or offers a plan, skip it or pick **Free**. You don't need to add a website.
- **GitHub** is where the bot's code lives. Cloudflare copies it from there into your account.
  1. Go to **github.com/signup**.
  2. Enter your email, make up a password and a username, and follow the steps.
  3. Enter the code GitHub emails you.

Save both passwords in your password manager.

## Step 1: Put the bot on Cloudflare

1. Click the **Deploy to Cloudflare** button on the Comment Bot page.
2. Log in to Cloudflare. When it asks to connect GitHub, click **Connect**, log in to GitHub and click **Authorize**. This lets Cloudflare put a copy of the bot in your GitHub account.
3. Keep the suggested names. Under **ADMIN_PASSWORD**, make up a password and save it in your password manager.
4. Click **Create and deploy** and wait for it to finish.
5. Open your bot's address and add `/admin` to the end. It looks like `https://comment-bot.yourname.workers.dev/admin`
6. Log in with any username and the password from step 3.

If you weren't asked for a password, the admin page shows how to add one in Cloudflare.

Keep this admin page open. You'll copy things from it and paste things into it.

## Step 2: Create a Meta app

1. Go to **developers.facebook.com**, log in with the Facebook account that manages your Page, and click **Get started** if you haven't used it before.
2. Click **My Apps**, then **Create app**.
3. Name it something like "Comment Bot", and add your email.
4. For the use case, pick **Manage messaging and content on Instagram**.
5. Connect your business portfolio (or create one when asked), then click **Create app**.

## Step 3: Add your App secret

1. In your app, open **App settings**, then **Basic**.
2. Next to **App secret**, click **Show** and copy it.
3. Paste it into **App secret** on your admin page and click **Save**.

While you're on the Basic page, fill in **Privacy policy URL**, **User data deletion** (your privacy policy URL works), **Category** and an **App icon**, then click **Save changes**.

## Step 4: Connect the webhook

1. In your app, open the Instagram use case (**Use cases**, then **Customise** next to Instagram) and choose **API setup with Facebook login**.
2. Add the permissions: **instagram_basic**, **instagram_manage_comments**, **instagram_manage_messages**, **pages_show_list**, **pages_read_engagement**, **pages_manage_metadata** and **business_management**.
3. Find **Configure webhooks**.
4. Copy **Callback URL** from your admin page and paste it into Meta.
5. Copy **Verify token** from your admin page and paste it into Meta.
6. Click **Verify and save**. Your admin page should now say "Meta checked the webhook".
7. In the list of webhook fields, make sure **comments** is subscribed.

## Step 5: Get your Instagram token

1. Go to **business.facebook.com/settings** and pick your business portfolio.
2. Open **Users**, then **System users**, and click **Add**. Name it "Comment Bot" and choose **Admin**.
3. Click **Assign assets** and give it full control of your **app**, your **Facebook Page** and your **Instagram account**.
4. Click **Generate token**, pick your app, and choose **Never** for expiry.
5. Tick the same seven permissions as in step 4.2, then generate the token. It starts with EAA.
6. Copy it and paste it into **Instagram token** on your admin page, then click **Save**.

Your admin page should now say "Connected to @yourname" and "Notifications turned on".

## Step 6: Make the app live

1. In your Meta app, open **Publish** (or the **App mode** switch at the top).
2. Switch it to **Live**. If Meta says something is missing, it's usually a field from step 3.

You don't need App Review. The bot only answers on your own account, which Meta allows without it.

## Step 7: Set your keyword and test

1. On your admin page, under **Keywords**, change the example keyword and link to yours.
2. Edit the public replies, DM texts and button texts. Put one per line. The bot picks one at random each time.
3. Click **Save**.
4. From a **different** Instagram account, comment your keyword on one of your posts.
5. Within a minute you should see a reply under the comment and a DM in that account's message requests.

Your own comments are ignored, so the test has to come from another account.

## If something doesn't work

Check **Recent problems** on your admin page first. The most common ones:

| What you see | What to do |
|---|---|
| "The App secret doesn't match" | Copy the App secret again (step 3) and save it. |
| "The token doesn't work" | Generate a new token (step 5) and save it. |
| "No Instagram account is connected" | In step 5.3, give the system user your Page and Instagram account, then make a new token. |
| No notifications from Meta at all | Check the app is Live (step 6) and comments is subscribed (step 4.7). Then save your token again, which turns notifications back on. |
| Public reply works, DM doesn't | In the Instagram app, open Settings and activity, then Messages and story replies, and turn on **Allow access to messages** (on some accounts it's under Connected tools). |

## Good to know

- The bot keeps comment IDs and link clicks for 30 days, then deletes them. It doesn't store names or message content.
- Instagram allows a reply only to comments from the last 7 days, and one DM per comment.
- Keep your App secret, Instagram token and admin password private. If one gets out, make a new one and save it on the admin page.
