require('dotenv').config()
const { Client } = require('discord.js-selfbot-v13')
const fs = require('fs')

// Bump services. Each server is bumped on every service independently, with its
// own cooldown and timer. A bump simply sends the slash command to the bot; if a
// service's bot isn't in the server the send fails gracefully and is retried later.
// userCooldownMs is a self-imposed per-account rest after that service's bump,
// tracked per service (Disboard only; 0 = no throttle).
const SERVICES = {
    disboard: { id: '302050872383242240',  command: 'bump', cooldownMs: 2  * 60 * 60 * 1000, userCooldownMs: 30 * 60 * 1000 },  // 2h, 30m rest
    discadia: { id: '1222548162741538938', command: 'bump', cooldownMs: 24 * 60 * 60 * 1000, userCooldownMs: 0 },               // 24h, no rest
}
const SERVICE_NAMES   = Object.keys(SERVICES)
const SERVICE_BY_BOTID = Object.fromEntries(
    Object.entries(SERVICES).map(([name, s]) => [s.id, name])
)

// A bump is only "done" once the service replies confirming it (or stating a cooldown).
// Until then we don't lock the long cooldown: we retry after RETRY_MS so a rejected
// bump (e.g. missing permission) isn't mistaken for success. After MAX_ATTEMPTS
// unconfirmed sends we back off to the full cooldown to avoid spamming the channel.
const RETRY_MS     = 10 * 60 * 1000
const MAX_ATTEMPTS = 3

// Support TOKENS=t1,t2,... or fall back to TOKEN
const tokens = process.env.TOKENS
    ? process.env.TOKENS.split(',').map(t => t.trim()).filter(Boolean)
    : [process.env.TOKEN]

// Support BUMP_CHANNELS=id1,id2,... or fall back to BUMP_CHANNEL
const channelIds = process.env.BUMP_CHANNELS
    ? process.env.BUMP_CHANNELS.split(',').map(t => t.trim()).filter(Boolean)
    : [process.env.BUMP_CHANNEL]

if (tokens.length === 0)    { console.error('No tokens found. Set TOKEN or TOKENS in .env');           process.exit(1) }
if (channelIds.length === 0){ console.error('No channels found. Set BUMP_CHANNEL or BUMP_CHANNELS in .env'); process.exit(1) }

const STATE_FILE = './state.json'

function loadState() {
    try {
        return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
    } catch {
        return { servers: {}, accounts: {} }
    }
}

function saveState() {
    const state = {
        servers: Object.fromEntries(servers.map(s => [
            s.channelId,
            Object.fromEntries(SERVICE_NAMES.map(name => [name, s.services[name].readyAt])),
        ])),
        accounts: Object.fromEntries(accounts.map(a => [a.index, { userReadyAt: a.userReadyAt }])),
    }
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2))
}

const savedState = loadState()

// Per-account state — user cooldown is tracked per service (see SERVICES.userCooldownMs)
const accounts = tokens.map((token, i) => {
    const saved = savedState.accounts?.[i]?.userReadyAt
    return {
        index:       i,
        token,
        client:      new Client(),
        tag:         null,
        userReadyAt: (saved && typeof saved === 'object') ? saved : {},   // keyed by service name
    }
})

// Per-server state — each server tracks its own cooldown per service independently
const servers = channelIds.map((channelId, i) => ({
    index:     i,
    channelId,
    channels:  {},   // keyed by account index: { [accountIndex]: channelObject }
    services:  Object.fromEntries(SERVICE_NAMES.map(name => [name, {
        readyAt:  savedState.servers?.[channelId]?.[name] ?? 0,
        timer:    null,
        attempts: 0,   // unconfirmed sends since the last confirmed bump
    }])),
}))

function log(server, account, msg) {
    const serverLabel  = servers.length > 1  ? `[Server ${server.index + 1}]` : ''
    const accountLabel = accounts.length > 1 ? `[Account ${account.index + 1}: ${account.tag}]` : ''
    console.log([serverLabel, accountLabel, msg].filter(Boolean).join(' '))
}

function scheduleNextBump(server, serviceName, delayMs, { jitter = true, note = '' } = {}) {
    const st = server.services[serviceName]
    if (st.timer) clearTimeout(st.timer)
    const extra  = jitter ? Math.floor(Math.random() * 60 * 60 * 1000) : 0  // up to 1 hour jitter
    const total  = delayMs + extra
    const bumpAt = new Date(Date.now() + total).toLocaleTimeString()
    console.log(`[Server ${server.index + 1}] [${serviceName}] Next bump in ${Math.ceil(total / 60000)} minutes (at ${bumpAt})${note}.`)
    st.timer = setTimeout(() => bumpServer(server, serviceName), total)
}

async function bumpServer(server, serviceName) {
    const service = SERVICES[serviceName]
    const st      = server.services[serviceName]
    const now     = Date.now()

    // Respect this service's cooldown for the server
    if (now < st.readyAt) {
        scheduleNextBump(server, serviceName, st.readyAt - now)
        return
    }

    // Pick the available account idle the longest (least-recently-used)
    const accessible = accounts.filter(a => server.channels[a.index])

    if (accessible.length === 0) {
        console.error(`[Server ${server.index + 1}] [${serviceName}] No accounts have access to this channel. Skipping.`)
        return
    }

    const ready = accessible
        .filter(a => now >= (a.userReadyAt[serviceName] ?? 0))
        .sort((a, b) => (a.userReadyAt[serviceName] ?? 0) - (b.userReadyAt[serviceName] ?? 0))

    if (ready.length === 0) {
        // All accounts on user cooldown for this service — wait for the soonest
        const soonest = accessible.reduce((min, a) =>
            (a.userReadyAt[serviceName] ?? 0) < (min.userReadyAt[serviceName] ?? 0) ? a : min)
        const wait = (soonest.userReadyAt[serviceName] ?? 0) - now
        console.log(`[Server ${server.index + 1}] [${serviceName}] All accounts on cooldown. Waiting ${Math.ceil(wait / 60000)} min.`)
        scheduleNextBump(server, serviceName, wait)
        return
    }

    const account = ready[0]
    const channel = server.channels[account.index]

    st.attempts++
    try {
        // Small human-like delay before sending
        await new Promise(r => setTimeout(r, 3000 + Math.floor(Math.random() * 12000)))
        await channel.sendSlash(service.id, service.command)
        account.userReadyAt[serviceName] = Date.now() + service.userCooldownMs
        saveState()
        log(server, account, `[${serviceName}] Bump requested (attempt ${st.attempts}) — awaiting confirmation.`)
    } catch (err) {
        log(server, account, `[${serviceName}] Bump send failed (attempt ${st.attempts}): ${err.message}`)
    }

    // The reply can arrive while we're still awaiting the send. If it already
    // committed a real cooldown (readyAt now in the future) it has also scheduled
    // the next bump, so don't clobber that with a retry timer.
    if (Date.now() < st.readyAt) return

    // The service's reply (handleServiceMessage) commits the real cooldown on success.
    // If none arrives, retry shortly — but back off after MAX_ATTEMPTS to avoid spamming.
    if (st.attempts >= MAX_ATTEMPTS) {
        console.log(`[Server ${server.index + 1}] [${serviceName}] No confirmation after ${st.attempts} attempts — backing off ${Math.ceil(service.cooldownMs / 60000)} min.`)
        st.readyAt  = Date.now() + service.cooldownMs
        st.attempts = 0
        saveState()
        scheduleNextBump(server, serviceName, service.cooldownMs)
    } else {
        scheduleNextBump(server, serviceName, RETRY_MS, { jitter: false, note: ' (retry if unconfirmed)' })
    }
}

// Disboard/Discadia send their confirmation and cooldown text inside an embed,
// not in plain message content — gather both so we can detect the outcome.
function messageText(message) {
    const parts = [message.content || '']
    for (const embed of message.embeds ?? []) {
        if (embed.title)        parts.push(embed.title)
        if (embed.description)  parts.push(embed.description)
        if (embed.footer?.text) parts.push(embed.footer.text)
        for (const field of embed.fields ?? []) parts.push(field.name, field.value)
    }
    return parts.join('\n')
}

function parseCooldownMs(content) {
    const hoursMatch   = content.match(/(\d+)\s+hour/)
    const minutesMatch = content.match(/(\d+)\s+minute/)
    const secondsMatch = content.match(/(\d+)\s+second/)
    const hours   = hoursMatch   ? parseInt(hoursMatch[1])   : 0
    const minutes = minutesMatch ? parseInt(minutesMatch[1]) : 0
    const seconds = secondsMatch ? parseInt(secondsMatch[1]) : 0
    const total = (hours * 3600 + minutes * 60 + seconds) * 1000
    return total > 0 ? total : null
}

function handleServiceMessage(server, serviceName, content) {
    const service = SERVICES[serviceName]
    const st      = server.services[serviceName]
    const lower   = content.toLowerCase()

    // A cooldown/rejection reply usually also contains the word "bumped"
    // (e.g. Discadia's "Already bumped recently, please try again in 11 hours"),
    // so detect the cooldown case FIRST — otherwise a rejection is misread as a
    // success and we'd wait the full cooldown instead of the shorter remaining time.
    const remainingMs = parseCooldownMs(content)
    const isCooldown  = remainingMs !== null
        || lower.includes('already bumped')
        || lower.includes('try again')

    if (isCooldown) {
        const waitMs = remainingMs ?? service.cooldownMs
        console.log(`[Server ${server.index + 1}] [${serviceName}] Cooldown: ${Math.ceil(waitMs / 60000)} min remaining.`)
        st.readyAt  = Date.now() + waitMs
        st.attempts = 0
        saveState()
        scheduleNextBump(server, serviceName, waitMs)
        return
    }

    if (lower.includes('bump done') || lower.includes('successfully bumped') || lower.includes('bumped')) {
        console.log(`[Server ${server.index + 1}] [${serviceName}] Bump confirmed. Scheduling next in ${Math.ceil(service.cooldownMs / 60000)} min.`)
        st.readyAt  = Date.now() + service.cooldownMs
        st.attempts = 0
        saveState()
        scheduleNextBump(server, serviceName, service.cooldownMs)
    }
}

let readyCount = 0
let initialBumpsDone = false

// Route bump-bot messages to the correct server tracker by service.
// Registered once per client (outside `ready`) to avoid listener stacking on reconnect.
const routeBotMessage = (message) => {
    if (!message?.author) return
    const serviceName = SERVICE_BY_BOTID[message.author.id]
    if (!serviceName) {
        const inBumpChannel = servers.some(s => s.channelId === message.channelId)
        if (inBumpChannel && (message.author.bot || message.applicationId || message.webhookId)) {
            console.log(`[diag] Unmatched message in bump channel — author.id=${message.author.id} applicationId=${message.applicationId} webhookId=${message.webhookId} tag=${message.author.tag}: ${messageText(message).slice(0, 100)}`)
        }
        return
    }
    const server = servers.find(s => s.channelId === message.channelId)
    if (server) handleServiceMessage(server, serviceName, messageText(message))
}

accounts.forEach((account) => {
    // Attach listeners once per client, outside `ready`, so reconnects don't stack them
    account.client.on('messageCreate', routeBotMessage)
    account.client.on('messageUpdate', (_oldMessage, newMessage) => routeBotMessage(newMessage))
    account.client.on('interactionCreate', (interaction) => {
        const serviceName = SERVICE_BY_BOTID[interaction.applicationId]
        if (!serviceName) return
        const server = servers.find(s => s.channelId === interaction.channelId)
        if (server) handleServiceMessage(server, serviceName, interaction.content ?? '')
    })

    account.client.on('ready', async () => {
        account.tag = account.client.user.tag
        console.log(`[Account ${account.index + 1}] Logged in as ${account.tag}`)

        // Fetch all channels for this account
        for (const server of servers) {
            try {
                server.channels[account.index] = await account.client.channels.fetch(server.channelId)
            } catch (err) {
                console.error(`[Account ${account.index + 1}] Could not fetch channel ${server.channelId}: ${err.message}`)
            }
        }

        readyCount++
        if (readyCount === accounts.length && !initialBumpsDone) {
            initialBumpsDone = true
            console.log(`All ${accounts.length} account(s) ready across ${servers.length} server(s). Bumping on: ${SERVICE_NAMES.join(', ')}.`)
            servers.forEach(server => {
                SERVICE_NAMES.forEach(serviceName => bumpServer(server, serviceName))
            })
        }
    })
})

// Stagger logins to avoid all accounts connecting from the same IP at once
;(async () => {
    for (const account of accounts) {
        account.client.login(account.token)
        if (account.index < accounts.length - 1) {
            const stagger = 5000 + Math.floor(Math.random() * 10000)
            await new Promise(r => setTimeout(r, stagger))
        }
    }
})()
