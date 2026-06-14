require('dotenv').config()
const { Client } = require('discord.js-selfbot-v13')
const fs = require('fs')

const SERVER_COOLDOWN_MS = 2 * 60 * 60 * 1000   // 2 hours
const USER_COOLDOWN_MS   = 30 * 60 * 1000         // 30 minutes
const DISBOARD_ID        = '302050872383242240'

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
        servers:  Object.fromEntries(servers.map(s  => [s.channelId, { serverReadyAt: s.serverReadyAt }])),
        accounts: Object.fromEntries(accounts.map(a => [a.index,     { userReadyAt:  a.userReadyAt  }])),
    }
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2))
}

const savedState = loadState()

// Per-account state — user cooldown is global per account across all servers
const accounts = tokens.map((token, i) => ({
    index:       i,
    token,
    client:      new Client(),
    tag:         null,
    userReadyAt: savedState.accounts?.[i]?.userReadyAt ?? 0,
}))

// Per-server state — each server tracks its own 2-hour cooldown independently
const servers = channelIds.map((channelId, i) => ({
    index:         i,
    channelId,
    channels:      {},   // keyed by account index: { [accountIndex]: channelObject }
    serverReadyAt: savedState.servers?.[channelId]?.serverReadyAt ?? 0,
    nextBumpTimer: null,
}))

function log(server, account, msg) {
    const serverLabel  = servers.length > 1  ? `[Server ${server.index + 1}]` : ''
    const accountLabel = accounts.length > 1 ? `[Account ${account.index + 1}: ${account.tag}]` : ''
    console.log([serverLabel, accountLabel, msg].filter(Boolean).join(' '))
}

function scheduleNextBump(server, delayMs) {
    if (server.nextBumpTimer) clearTimeout(server.nextBumpTimer)
    const jitter = Math.floor(Math.random() * 60 * 60 * 1000)  // up to 1 hour jitter
    const total  = delayMs + jitter
    const bumpAt = new Date(Date.now() + total).toLocaleTimeString()
    console.log(`[Server ${server.index + 1}] Next bump in ${Math.ceil(total / 60000)} minutes (at ${bumpAt}).`)
    server.nextBumpTimer = setTimeout(() => bumpServer(server), total)
}

async function bumpServer(server) {
    const now = Date.now()

    // Respect server cooldown
    if (now < server.serverReadyAt) {
        scheduleNextBump(server, server.serverReadyAt - now)
        return
    }

    // Pick the available account idle the longest (least-recently-used)
    const accessible = accounts.filter(a => server.channels[a.index])

    if (accessible.length === 0) {
        console.error(`[Server ${server.index + 1}] No accounts have access to this channel. Skipping.`)
        return
    }

    const ready = accessible
        .filter(a => now >= a.userReadyAt)
        .sort((a, b) => a.userReadyAt - b.userReadyAt)

    if (ready.length === 0) {
        // All accounts on user cooldown — wait for the soonest
        const soonest = accessible.reduce((min, a) => a.userReadyAt < min.userReadyAt ? a : min)
        const wait = soonest.userReadyAt - now
        console.log(`[Server ${server.index + 1}] All accounts on cooldown. Waiting ${Math.ceil(wait / 60000)} min.`)
        scheduleNextBump(server, wait)
        return
    }

    const account = ready[0]
    const channel = server.channels[account.index]

    try {
        await channel.sendSlash(DISBOARD_ID, 'bump')
        account.userReadyAt  = Date.now() + USER_COOLDOWN_MS
        server.serverReadyAt = Date.now() + SERVER_COOLDOWN_MS
        saveState()
        log(server, account, 'Bump sent!')
        scheduleNextBump(server, SERVER_COOLDOWN_MS)
    } catch (err) {
        log(server, account, `Bump failed: ${err.message}`)
        scheduleNextBump(server, SERVER_COOLDOWN_MS)
    }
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

function handleDisboardMessage(server, content) {
    const lower = content.toLowerCase()

    if (lower.includes('bump done') || lower.includes('bumped')) {
        console.log(`[Server ${server.index + 1}] Disboard confirmed bump. Scheduling next in 2 hours.`)
        server.serverReadyAt = Date.now() + SERVER_COOLDOWN_MS
        saveState()
        scheduleNextBump(server, SERVER_COOLDOWN_MS)
        return
    }

    const remainingMs = parseCooldownMs(content)
    if (remainingMs !== null) {
        console.log(`[Server ${server.index + 1}] Disboard cooldown: ${Math.ceil(remainingMs / 60000)} min remaining.`)
        server.serverReadyAt = Date.now() + remainingMs
        saveState()
        scheduleNextBump(server, remainingMs)
    }
}

let readyCount = 0

accounts.forEach((account) => {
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

        // Route Disboard messages to the correct server tracker
        account.client.on('messageCreate', (message) => {
            if (message.author.id !== DISBOARD_ID) return
            const server = servers.find(s => s.channelId === message.channelId)
            if (server) handleDisboardMessage(server, message.content)
        })

        account.client.on('interactionCreate', (interaction) => {
            if (interaction.applicationId !== DISBOARD_ID) return
            const server = servers.find(s => s.channelId === interaction.channelId)
            if (server) handleDisboardMessage(server, interaction.content ?? '')
        })

        readyCount++
        if (readyCount === accounts.length) {
            console.log(`All ${accounts.length} account(s) ready across ${servers.length} server(s). Starting bump loops.`)
            servers.forEach(server => bumpServer(server))
        }
    })

    account.client.login(account.token)
})
