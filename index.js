const { 
    Client, 
    GatewayIntentBits, 
    EmbedBuilder, 
    Events, 
    ActivityType,
    ActionRowBuilder, 
    ButtonBuilder, 
    ButtonStyle,
    ComponentType
} = require('discord.js');
const { 
    joinVoiceChannel, 
    createAudioPlayer, 
    createAudioResource, 
    AudioPlayerStatus, 
    VoiceConnectionStatus, 
    entersState 
} = require('@discordjs/voice');
const play = require('play-dl');
const ffmpegPath = require('ffmpeg-static'); 
const express = require('express'); 
const path = require('path');
const { google } = require('googleapis');
require('dotenv').config();

// --- 1. CẤU HÌNH SERVER & GOOGLE DRIVE ---
const app = express();
const PORT = process.env.PORT || 3001;
process.env.FFMPEG_PATH = ffmpegPath;

const DISCORD_TOKEN = process.env.DISCORD_TOKEN;
const GOOGLE_API_KEY = process.env.GOOGLE_API_KEY;
const DRIVE_FOLDER_ID = process.env.GOOGLE_DRIVE_FOLDER_ID;
const PREFIX = '.';

const queues = new Map();
const guildSettings = new Map();
let driveLibrary = []; 

// Setup Google Drive
const drive = google.drive({ version: 'v3', auth: GOOGLE_API_KEY });

async function loadDriveLibrary() {
    try {
        console.log('🔄 [DRIVE] Đang quét nhạc từ Google Drive...');
        const res = await drive.files.list({
            q: `'${DRIVE_FOLDER_ID}' in parents and mimeType contains 'audio/' and trashed=false`,
            fields: 'files(id, name)',
            pageSize: 1000
        });
        
        if (res.data.files && res.data.files.length > 0) {
            driveLibrary = res.data.files.map(f => ({
                id: f.id,
                title: f.name.replace(/\.(mp3|wav|flac|m4a)$/i, ''), 
                url: `https://www.googleapis.com/drive/v3/files/${f.id}?alt=media&key=${GOOGLE_API_KEY}`,
                duration: 0, 
                source: 'drive'
            }));
            console.log(`✅ [DRIVE] Đã tải ${driveLibrary.length} bài hát.`);
        } else {
            console.log('⚠️ [DRIVE] Không tìm thấy bài hát nào.');
        }
    } catch (error) {
        console.error('❌ [DRIVE] Lỗi tải thư viện:', error.message);
    }
}
loadDriveLibrary(); 

// --- 2. CẤU HÌNH WEB SERVER (EXPRESS) ---
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/library', (req, res) => res.json(driveLibrary));

app.get('/api/status', (req, res) => {
    const data = [];
    queues.forEach((queue, guildId) => {
        data.push({
            guildId: guildId,
            guildName: queue.voiceChannel.guild.name,
            current: queue.songs[0] || null,
            queue: queue.songs.slice(1),
            isPlaying: queue.isPlaying
        });
    });
    res.json(data);
});

app.post('/api/refresh', async (req, res) => {
    await loadDriveLibrary(); 
    res.json({ success: true, count: driveLibrary.length });
});

app.post('/api/add', (req, res) => {
    const { guildId, songId } = req.body;
    const songData = driveLibrary.find(s => s.id === songId);
    
    if (!songData) return res.status(404).json({ error: 'Song not found' });
    const queue = queues.get(guildId);
    if (!queue) return res.status(400).json({ error: 'Bot chưa vào phòng voice.' });

    const track = {
        title: songData.title,
        url: songData.url,
        duration: 0, 
        thumbnail: 'https://ssl.gstatic.com/images/branding/product/1x/drive_2020q4_48dp.png',
        artist: 'Google Drive',
        requester: 'Web Dashboard',
        source: 'drive'
    };

    queue.songs.push(track);
    if (!queue.isPlaying) queue.processQueue();
    res.json({ success: true, title: track.title });
});

app.post('/api/skip', (req, res) => {
    const { guildId } = req.body;
    const queue = queues.get(guildId);
    if (queue) {
        queue.skip();
        return res.json({ success: true });
    }
    res.status(400).json({ error: 'No queue' });
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`🌍 [SERVER] Web Dashboard chạy tại http://0.0.0.0:${PORT}`);
});

// --- 3. DISCORD BOT LOGIC ---

const EMOJI = {
    SKIP_REACT: { id: '1469431974467735653', full: '<:skip:1469431974467735653>' },
    BACK:       { id: '1469440001220542718', full: '<:skipback:1469440001220542718>' },
    PAUSE:      { id: '1469440005872161021', full: '<:pause:1469440005872161021>' },
    PLAY:       { id: '1469440007767851028', full: '<:play:1469440007767851028>' },
    NEXT:       { id: '1469440003942646000', full: '<:nextbutton:1469440003942646000>' }
};

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildMessageReactions
    ]
});

function formatDuration(seconds) {
    if (!seconds) return '00:00';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    const mStr = m.toString().padStart(2, '0');
    const sStr = s.toString().padStart(2, '0');
    return h > 0 ? `${h}:${mStr}:${sStr}` : `${mStr}:${sStr}`;
}

class MusicQueue {
    constructor(textChannel, voiceChannel) {
        this.textChannel = textChannel;
        this.voiceChannel = voiceChannel;
        this.connection = null;
        this.player = createAudioPlayer();
        this.songs = []; 
        this.volume = 100;
        this.isPlaying = false;
        this.disconnectTimer = null;
        this.nowPlayingMessage = null;
        this.collector = null;

        this.player.on('stateChange', (oldState, newState) => {
            if (newState.status === AudioPlayerStatus.Idle && oldState.status !== AudioPlayerStatus.Idle) {
                this.songs.shift(); 
                this.processQueue();
            }
        });

        this.player.on('error', error => {
            console.error('Player Error:', error);
            this.textChannel.send(`❌ Lỗi phát nhạc: ${error.message}`);
            this.songs.shift();
            this.processQueue();
        });
    }

    async connect() {
        this.connection = joinVoiceChannel({
            channelId: this.voiceChannel.id,
            guildId: this.voiceChannel.guild.id,
            adapterCreator: this.voiceChannel.guild.voiceAdapterCreator,
        });
        this.connection.subscribe(this.player);

        this.connection.on(VoiceConnectionStatus.Disconnected, async () => {
            try {
                await Promise.race([
                    entersState(this.connection, VoiceConnectionStatus.Signalling, 5_000),
                    entersState(this.connection, VoiceConnectionStatus.Connecting, 5_000),
                ]);
            } catch (error) {
                this.destroy();
            }
        });
    }

    async addSong(query, originalMessage) {
        try {
            const isYouTubeUrl = play.yt_validate(query) !== false;
            const isSoundCloudUrl = query.includes('soundcloud.com');

            // 1. Nếu là Link YouTube
            if (isYouTubeUrl) {
                if (query.includes('list=')) {
                    const playlist = await play.playlist_info(query, { incomplete: true });
                    const videos = await playlist.all_videos();
                    videos.forEach(v => this.songs.push({
                        title: v.title, url: v.url, duration: v.durationInSec,
                        thumbnail: v.thumbnails[0]?.url, artist: v.channel?.name,
                        requester: originalMessage.author, source: 'youtube'
                    }));
                    originalMessage.reply(`✅ Đã thêm Playlist YT: **${playlist.title}** (${videos.length} bài)`);
                } else {
                    const vInfo = await play.video_info(query);
                    const v = vInfo.video_details;
                    this.songs.push({
                        title: v.title, url: v.url, duration: v.durationInSec,
                        thumbnail: v.thumbnails[0]?.url, artist: v.channel?.name,
                        requester: originalMessage.author, source: 'youtube'
                    });
                    if (this.isPlaying) originalMessage.reply(`🎵 Đã thêm: **${v.title}**`);
                }
                if (!this.isPlaying) this.processQueue();
                return;
            }

            // 2. Nếu là Link SoundCloud
            if (isSoundCloudUrl) {
                if (query.includes('/sets/')) {
                    const playlist = await play.soundcloud(query);
                    const tracks = await playlist.all_tracks();
                    tracks.forEach(t => this.songs.push({
                        title: t.name, url: t.url, duration: t.durationInSec,
                        thumbnail: t.thumbnail, artist: t.user?.name,
                        requester: originalMessage.author, source: 'soundcloud'
                    }));
                    originalMessage.reply(`🎵 Đã thêm Playlist SC: **${playlist.name}** (${tracks.length} bài)`);
                } else {
                    const scInfo = await play.soundcloud(query);
                    this.songs.push({
                        title: scInfo.name, url: scInfo.url, duration: scInfo.durationInSec,
                        thumbnail: scInfo.thumbnail, artist: scInfo.user?.name,
                        requester: originalMessage.author, source: 'soundcloud'
                    });
                    if (this.isPlaying) originalMessage.reply(`🎵 Đã thêm: **${scInfo.name}**`);
                }
                if (!this.isPlaying) this.processQueue();
                return;
            }

            // 3. Tìm kiếm theo tên (Mặc định YouTube)
            const replyMessage = await originalMessage.reply(`🔍 Đang tìm **"${query}"** trên YouTube...`);
            const results = await play.search(query, { limit: 5, source: { youtube: 'video' } });

            if (results.length === 0) return replyMessage.edit(`❌ Không tìm thấy kết quả.`);

            const description = results.map((v, i) => 
                `**${i + 1}.** [${v.title}](${v.url})\n👤 ${v.channel?.name} | ⏱️ ${v.durationRaw}`
            ).join('\n\n');

            const embed = new EmbedBuilder()
                .setTitle(`Kết quả tìm kiếm YouTube`)
                .setDescription(description)
                .setColor('#FF0000')
                .setFooter({ text: 'Chọn bài bằng nút bên dưới (30s)' });

            const row = new ActionRowBuilder();
            results.forEach((_, i) => {
                row.addComponents(new ButtonBuilder().setCustomId(`sel_${i}`).setLabel(`${i + 1}`).setStyle(ButtonStyle.Danger));
            });

            await replyMessage.edit({ content: null, embeds: [embed], components: [row] });

            const collector = replyMessage.createMessageComponentCollector({ 
                filter: i => i.user.id === originalMessage.author.id, 
                time: 30000 
            });

            collector.on('collect', async (i) => {
                const index = parseInt(i.customId.split('_')[1]);
                const v = results[index];
                this.songs.push({
                    title: v.title, url: v.url, duration: v.durationInSec,
                    thumbnail: v.thumbnails[0]?.url, artist: v.channel?.name,
                    requester: originalMessage.author, source: 'youtube'
                });
                await i.update({ content: `✅ Đã chọn: **${v.title}**`, embeds: [], components: [] });
                collector.stop();
                if (!this.isPlaying) this.processQueue();
            });

        } catch (e) {
            console.error(e);
            originalMessage.reply(`❌ Lỗi: ${e.message}`);
        }
    }

    async processQueue() {
        if (this.collector) this.collector.stop();
        if (this.disconnectTimer) { clearTimeout(this.disconnectTimer); this.disconnectTimer = null; }

        if (this.songs.length === 0) {
            this.isPlaying = false;
            this.textChannel.send('Đã phát hết nhạc. Bot sẽ rời đi sau 5 phút.');
            this.disconnectTimer = setTimeout(() => { if (this.songs.length === 0) this.destroy(); }, 300000);
            return;
        }

        this.isPlaying = true;
        const song = this.songs[0];
        let resource;

        try {
            if (song.source === 'drive') {
                resource = createAudioResource(song.url, { inlineVolume: true });
            } else {
                // Tách nhạc và stream trực tiếp cho cả YT và SC
                const stream = await play.stream(song.url);
                resource = createAudioResource(stream.stream, { inputType: stream.type, inlineVolume: true });
            }
            
            resource.volume.setVolume(this.volume / 100);
            this.player.play(resource);

            const embed = new EmbedBuilder()
                .setTitle(`Đang phát từ ${song.source.toUpperCase()}`)
                .setColor(song.source === 'youtube' ? 'Red' : 'Orange')
                .setDescription(`**[${song.title}](${song.url})**`)
                .addFields(
                    { name: 'Kênh/Ca sĩ', value: song.artist || 'Unknown', inline: true },
                    { name: 'Thời lượng', value: formatDuration(song.duration), inline: true },
                    { name: 'Người yêu cầu', value: `${song.requester}`, inline: true }
                );
            if (song.thumbnail) embed.setThumbnail(song.thumbnail);

            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId('back').setEmoji(EMOJI.BACK.id).setStyle(ButtonStyle.Success),
                new ButtonBuilder().setCustomId('pause').setEmoji(EMOJI.PAUSE.id).setStyle(ButtonStyle.Success),
                new ButtonBuilder().setCustomId('next').setEmoji(EMOJI.NEXT.id).setStyle(ButtonStyle.Success)
            );
            
            this.nowPlayingMessage = await this.textChannel.send({ embeds: [embed], components: [row] });
            this.collector = this.nowPlayingMessage.createMessageComponentCollector();

            this.collector.on('collect', async (i) => {
                if (i.customId === 'next') { this.player.stop(); i.reply({ content: '⏭️ Skip!', ephemeral: true }); }
                else if (i.customId === 'back') { this.processQueue(); i.reply({ content: '🔄 Replay!', ephemeral: true }); }
                else if (i.customId === 'pause') {
                    if (this.player.state.status === AudioPlayerStatus.Paused) {
                        this.player.unpause(); i.reply({ content: '▶️ Resume!', ephemeral: true });
                    } else {
                        this.player.pause(); i.reply({ content: '⏸️ Pause!', ephemeral: true });
                    }
                }
            });

        } catch (error) {
            console.error(error);
            this.songs.shift();
            this.processQueue();
        }
    }

    skip() { this.player.stop(); }
    destroy() {
        this.songs = []; this.player.stop();
        if (this.connection) this.connection.destroy();
        queues.delete(this.voiceChannel.guild.id);
    }
}

client.once(Events.ClientReady, async (c) => {
    console.log(`Bot đã online: ${c.user.tag}`);
    try {
        const clientID = await play.getFreeClientID();
        await play.setToken({ soundcloud: { client_id: clientID } });
    } catch (e) { console.error('⚠️ Lỗi SC Token'); }
});

client.on('messageCreate', async (message) => {
    if (message.author.bot || !message.content.startsWith(PREFIX)) return;
    const args = message.content.slice(PREFIX.length).trim().split(/ +/);
    const command = args.shift().toLowerCase();
    const query = args.join(' ');
    const guildId = message.guild.id;

    if (command === 'setvoice') {
        let targetChannel = message.mentions.channels.first() || message.channel;
        guildSettings.set(guildId, targetChannel.id);
        return message.reply(`Đã đặt kênh điều khiển bot tại ${targetChannel}`);
    }

    const allowedChannelId = guildSettings.get(guildId);
    if (allowedChannelId && allowedChannelId !== message.channel.id) return; 

    if (command === 'play' || command === 'p') {
        const voiceChannel = message.member.voice.channel;
        if (!voiceChannel) return message.reply('Vào voice channel trước!');
        
        let queue = queues.get(guildId);
        if (!queue) {
            queue = new MusicQueue(message.channel, voiceChannel);
            queues.set(guildId, queue);
            await queue.connect();
        }
        if (query) await queue.addSong(query, message);
        else message.reply('🤖 Đã vào phòng! Chọn nhạc từ Dashboard hoặc nhập tên bài hát.');
    }

    if (command === 'skip' || command === 's') {
        const queue = queues.get(guildId);
        if (queue) { queue.skip(); message.react('⏭️'); }
    }

    if (command === 'stop' || command === 'leave') {
        const queue = queues.get(guildId);
        if (queue) { queue.destroy(); message.react('👋'); }
    }

    if (['queue', 'q'].includes(command)) {
        const queue = queues.get(guildId);
        if (!queue || queue.songs.length === 0) return message.reply('Hàng chờ trống.');
        const list = queue.songs.slice(0, 10).map((t, i) => `${i === 0 ? '▶️' : `\`${i}.\``} ${t.title}`).join('\n');
        message.channel.send({ embeds: [new EmbedBuilder().setTitle('Hàng chờ').setDescription(list).setColor('Orange')] });
    }
});

client.login(DISCORD_TOKEN);