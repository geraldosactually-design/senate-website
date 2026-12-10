# Senate Website — free-tier starter

This starter keeps exactly four navigation tabs:
1. Home
2. View The Senate
3. Staff Members
4. About Us

Bills and Senate member information live inside **View The Senate**, not as extra navigation tabs.

## Free-tier architecture
- Cloudflare Workers + Static Assets: website hosting and API
- Cloudflare D1: database
- Discord OAuth2: Owner sign-in
- Discord Bot API: server role list, member lookup, role assignment/removal

All have free tiers/quotas. Free tiers can change and are subject to provider limits. A custom domain is optional and usually costs money; use the free `workers.dev` address.

## Discord setup
1. Create an application at https://discord.com/developers/applications.
2. In OAuth2, add this redirect URL after deploying:
   `https://YOUR-WORKER.workers.dev/api/auth/callback`
3. Create a Bot under the Bot tab and copy its token.
4. Enable the **Server Members Intent** if Discord requires it for your bot's member access.
5. Invite the bot to your server with `Manage Roles` permission.
6. In Server Settings > Roles, move the bot's role ABOVE every role it should assign.
7. Copy your Discord server ID, Owner user ID, and application client ID.
8. Put secrets in Cloudflare Worker secrets only. Never put the bot token or client secret in frontend code.

The Owner must be a member of the configured server. The bot can only assign roles below its highest role.

## Configure and deploy
Install Node.js on a computer if possible, then:

```bash
npm install
npx wrangler login
npx wrangler d1 create senate-db
```

Copy the returned database ID into `wrangler.toml`, then create the tables:

```bash
npx wrangler d1 execute senate-db --remote --file=./schema.sql
```

Set the variables in `wrangler.toml`:
- `DISCORD_CLIENT_ID`
- `DISCORD_GUILD_ID`
- `OWNER_DISCORD_ID`
- `APP_ORIGIN` (your `workers.dev` origin)

Set secrets:

```bash
npx wrangler secret put DISCORD_CLIENT_SECRET
npx wrangler secret put DISCORD_BOT_TOKEN
npx wrangler secret put SESSION_SECRET
```

Deploy:

```bash
npm run deploy
```

Your website and API are served from the same Worker URL. Add that exact URL plus `/api/auth/callback` to Discord OAuth2 redirect URLs.

## Owner access
Only the Discord account whose numeric ID matches `OWNER_DISCORD_ID` can use the management endpoints. The Owner signs in with Discord OAuth2. There is no shared password or frontend-only Owner switch.

## Staff workflow
- Owner opens Staff Members and chooses Manage Staff.
- Owner pastes a Discord profile link such as `https://discord.com/users/123456789012345678`.
- Backend validates the ID and checks that the person is in the configured Discord server.
- Backend retrieves their Discord username/avatar and the server's current roles.
- Owner chooses a Senate title and one Discord role.
- On save, backend assigns that role in Discord and stores the staff profile in D1.
- Removing a staff profile also removes the selected role from Discord.

The staff title is separate from the Discord role. Discord role names shown in the dropdown are fetched from the actual server.

## Security and operational notes
- Keep bot token and OAuth client secret in Worker secrets.
- Use a dedicated Discord bot and give it only the permissions it needs.
- Discord role hierarchy can block assignments; this is expected and will be reported.
- Only public staff profiles marked visible are shown publicly.
- Do not expose private staff data or secrets in frontend code.
- Back up your D1 database periodically.
- Free tiers have usage limits and no uptime guarantee.
