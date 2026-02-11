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
const express = require('express'); // Dùng Express thay http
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
let driveLibrary = []; // Cache danh sách nhạc Drive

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
                title: f.name.replace(/\.(mp3|wav|flac|m4a)$/i, ''), // Xóa đuôi file cho đẹp
                url: `https://www.googleapis.com/drive/v3/files/${f.id}?alt=media&key=${GOOGLE_API_KEY}`,
                duration: 0, // Drive API không trả về duration trực tiếp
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
loadDriveLibrary(); // Chạy ngay khi khởi động

// --- 2. CẤU HÌNH WEB SERVER (EXPRESS) ---
app.use(express.json());
// Phục vụ giao diện Dashboard từ thư mục public
app.use(express.static(path.join(__dirname, 'public')));

// API: Lấy danh sách nhạc Drive
app.get('/api/library', (req, res) => res.json(driveLibrary));

// API: Lấy trạng thái Bot (cho Dashboard)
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
    await loadDriveLibrary(); // Gọi hàm quét lại
    res.json({ success: true, count: driveLibrary.length });
});
// API: Thêm nhạc từ Dashboard
app.post('/api/add', (req, res) => {
    const { guildId, songId } = req.body;
    const songData = driveLibrary.find(s => s.id === songId);
    
    if (!songData) return res.status(404).json({ error: 'Song not found' });
    const queue = queues.get(guildId);
    if (!queue) return res.status(400).json({ error: 'Bot chưa vào phòng voice.' });

    // Tạo object bài hát chuẩn
    const track = {
        title: songData.title,
        url: songData.url,
        duration: 0, 
        thumbnail: 'https://ssl.gstatic.com/images/branding/product/1x/drive_2020q4_48dp.png',
        artist: 'Google Drive',
        requester: 'Web Dashboard',
        isDrive: true
    };

    queue.songs.push(track);
    
    // Nếu bot đang rảnh thì phát luôn
    if (!queue.isPlaying) queue.processQueue();
    
    res.json({ success: true, title: track.title });
});

// API: Skip nhạc từ Dashboard
app.post('/api/skip', (req, res) => {
    const { guildId } = req.body;
    const queue = queues.get(guildId);
    if (queue) {
        queue.skip();
        return res.json({ success: true });
    }
    res.status(400).json({ error: 'No queue' });
});

app.listen(PORT, '0.0.0.0', () => { // <--- THÊM '0.0.0.0' VÀO ĐÂY
    console.log(`🌍 [SERVER] Web Dashboard chạy tại http://0.0.0.0:${PORT}`);
});

// --- 3. DISCORD BOT LOGIC (GIỮ NGUYÊN CODE CŨ CỦA BẠN) ---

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
    
    if (h > 0) {
        return `${h}:${mStr}:${sStr}`;
    } else {
        return `${mStr}:${sStr}`;
    }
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

    // --- LOGIC ADD SONG CŨ (SOUNDCLOUD SEARCH + BUTTONS) ---
    async addSong(query, originalMessage) {
        try {
            const isUrl = query.startsWith('http');
            const isYoutube = isUrl && (query.includes('youtube.com') || query.includes('youtu.be'));
            const isSoundCloud = isUrl && (query.includes('soundcloud.com'));

            if (isSoundCloud) {
                if (query.includes('/sets/')) {
                    const playlist = await play.soundcloud(query);
                    const tracks = await playlist.all_tracks();
                    
                    tracks.forEach(track => {
                        this.songs.push({
                            title: track.name,
                            url: track.url,
                            duration: track.durationInSec,
                            thumbnail: track.thumbnail,
                            artist: (track.user && track.user.name) ? track.user.name : 'Unknown',
                            requester: originalMessage.author,
                            isDrive: false
                        });
                    });

                    originalMessage.reply(`🎵 Đã thêm Playlist: **${playlist.name}** (${tracks.length} bài)`);
                    if (!this.isPlaying) this.processQueue();
                    return;
                }
                
                const scInfo = await play.soundcloud(query);
                const song = {
                    title: scInfo.name,
                    url: scInfo.url,
                    duration: scInfo.durationInSec,
                    thumbnail: scInfo.thumbnail,
                    artist: (scInfo.user && scInfo.user.name) ? scInfo.user.name : 'Unknown',
                    requester: originalMessage.author,
                    isDrive: false
                };

                this.songs.push(song);
                
                if (this.isPlaying) {
                    originalMessage.reply(`🎵 Đã thêm vào hàng chờ: **${song.title}**`);
                } else {
                    this.processQueue();
                }
                return;
            }

            let searchTerm = query;
            let replyMessage = null;

            if (isYoutube) {
                try {
                    const ytInfo = await play.video_info(query);
                    searchTerm = ytInfo.video_details.title;
                } catch (e) {
                    originalMessage.reply("❌ Không thể lấy thông tin từ link YouTube này. Thử tìm bằng tên bài hát.");
                    return;
                }
            }

            replyMessage = await originalMessage.reply(`🔍 Đang tìm kiếm **"${searchTerm}"** trên SoundCloud...`);

            const results = await play.search(searchTerm, {
                limit: 5,
                source: { soundcloud: 'tracks' }
            });

            if (results.length === 0) {
                await replyMessage.edit(`❌ Không tìm thấy kết quả nào cho "**${searchTerm}"**.`);
                return;
            }

            const description = results.map((track, index) => 
                `**${index + 1}.** [${track.name}](${track.url})\n👤 ${track.user.name} | ⏱️ ${formatDuration(track.durationInSec)}`
            ).join('\n\n');

            const searchEmbed = new EmbedBuilder()
                .setTitle(`Kết quả trên SoundCloud`)
                .setDescription(description)
                .setColor('Blue')
                .setFooter({ text: 'Chọn bài hát bằng cách bấm nút bên dưới (30s)' });

            const row = new ActionRowBuilder();
            results.forEach((_, index) => {
                row.addComponents(
                    new ButtonBuilder()
                        .setCustomId(`select_${index}`)
                        .setLabel(`${index + 1}`)
                        .setStyle(ButtonStyle.Primary)
                );
            });

            await replyMessage.edit({ content: null, embeds: [searchEmbed], components: [row] });

            const filter = i => i.user.id === originalMessage.author.id;
            const collector = replyMessage.createMessageComponentCollector({ 
                filter, 
                componentType: ComponentType.Button, 
                time: 30000 
            });

            collector.on('collect', async (interaction) => {
                const index = parseInt(interaction.customId.split('_')[1]);
                const selectedTrack = results[index];

                const song = {
                    title: selectedTrack.name,
                    url: selectedTrack.url,
                    duration: selectedTrack.durationInSec,
                    thumbnail: selectedTrack.thumbnail,
                    artist: (selectedTrack.user && selectedTrack.user.name) ? selectedTrack.user.name : 'Unknown',
                    requester: originalMessage.author,
                    isDrive: false
                };

                this.songs.push(song);

                const confirmEmbed = new EmbedBuilder()
                    .setColor('Green')
                    .setDescription(`🎵 **Đã chọn:** [${song.title}](${song.url})\nĐã thêm vào hàng chờ.`);
                
                await interaction.update({ content: null, embeds: [confirmEmbed], components: [] });
                
                collector.stop('selected');

                if (!this.isPlaying) {
                    this.processQueue();
                }
            });

            collector.on('end', async (collected, reason) => {
                if (reason !== 'selected') {
                    const disabledRow = new ActionRowBuilder();
                    results.forEach((_, index) => {
                        disabledRow.addComponents(
                            new ButtonBuilder()
                                .setCustomId(`select_${index}`)
                                .setLabel(`${index + 1}`)
                                .setStyle(ButtonStyle.Secondary)
                                .setDisabled(true)
                        );
                    });
                    try {
                        if (replyMessage.editable) {
                            await replyMessage.edit({ content: '❌ Hết thời gian chọn.', components: [disabledRow] });
                        }
                    } catch (e) {}
                }
            });

        } catch (e) {
            console.error(e);
            const errMsg = `❌ Lỗi: ${e.message || 'Lỗi xử lý nhạc.'}`;
            if (originalMessage) originalMessage.reply(errMsg);
        }
    }

    // --- LOGIC PHÁT NHẠC (ĐÃ UPDATE ĐỂ HỖ TRỢ DRIVE) ---
    async processQueue() {
        if (this.collector) this.collector.stop();
        
        if (this.disconnectTimer) {
            clearTimeout(this.disconnectTimer);
            this.disconnectTimer = null;
        }

        if (this.songs.length === 0) {
            this.isPlaying = false;
            this.textChannel.send('Đã phát hết nhạc. MeoU sẽ rời đi trong nước mắt sau 5 phút nữa.');
            
            this.disconnectTimer = setTimeout(() => {
                if (this.songs.length === 0) {
                    this.destroy();
                    this.textChannel.send(' MeoU đã rời phòng do không còn ai muốn nghe nhạc nữa T.T.');
                }
            }, 5 * 60 * 1000); 
            return;
        }

        this.isPlaying = true;
        const song = this.songs[0];
        let resource;

        try {
            // === [CHECK NGUỒN NHẠC] ===
            if (song.isDrive) {
                // Nếu là nhạc Drive, tạo resource trực tiếp từ URL
                resource = createAudioResource(song.url, { inlineVolume: true });
            } else {
                // Nếu là nhạc SoundCloud, dùng play-dl như cũ
                const stream = await play.stream(song.url);
                resource = createAudioResource(stream.stream, {
                    inputType: stream.type,
                    inlineVolume: true 
                });
            }
            
            resource.volume.setVolume(this.volume / 100);
            this.player.play(resource);

            const embed = new EmbedBuilder()
                .setTitle(song.isDrive ? 'Đang phát từ Google Drive' : 'Đang phát từ SoundCloud <:scr:1469614485256933639>')
                .setColor(song.isDrive ? 'Green' : 'Orange')
                .setDescription(`**Tên Bài Hát:**\n[${song.title}](${song.url})`)
                .addFields(
                    { name: 'Ca sĩ', value: song.artist || 'Unknown', inline: true },
                    { name: 'Thời lượng', value: formatDuration(song.duration), inline: true },
                    { name: 'Người yêu cầu', value: `${song.requester}`, inline: true }
                );

            if (song.thumbnail) embed.setThumbnail(song.thumbnail);

            const row = new ActionRowBuilder()
                .addComponents(
                    new ButtonBuilder().setCustomId('btn_back').setEmoji(EMOJI.BACK.id).setStyle(ButtonStyle.Success),
                    new ButtonBuilder().setCustomId('btn_pause').setEmoji(EMOJI.PAUSE.id).setStyle(ButtonStyle.Success),
                    new ButtonBuilder().setCustomId('btn_next').setEmoji(EMOJI.NEXT.id).setStyle(ButtonStyle.Success)
                );
            
            this.nowPlayingMessage = await this.textChannel.send({ embeds: [embed], components: [row] });

            this.collector = this.nowPlayingMessage.createMessageComponentCollector({
                componentType: ComponentType.Button
            });

            this.collector.on('collect', async (interaction) => {
                try {
                    if (interaction.customId === 'btn_back') {
                        await interaction.reply({ content: `${EMOJI.BACK.full} Phát lại bài hát từ đầu.`, ephemeral: true });
                        this.processQueue(); 
                    } 
                    else if (interaction.customId === 'btn_next') {
                        await interaction.reply({ content: `${EMOJI.NEXT.full} Đã chuyển bài.`, ephemeral: true });
                        this.player.stop(); 
                    } 
                    else if (interaction.customId === 'btn_pause') {
                        const isPaused = this.player.state.status === AudioPlayerStatus.Paused;
                        if (isPaused) {
                            this.player.unpause();
                            const newRow = new ActionRowBuilder().addComponents(
                                new ButtonBuilder().setCustomId('btn_back').setEmoji(EMOJI.BACK.id).setStyle(ButtonStyle.Success),
                                new ButtonBuilder().setCustomId('btn_pause').setEmoji(EMOJI.PAUSE.id).setStyle(ButtonStyle.Success),
                                new ButtonBuilder().setCustomId('btn_next').setEmoji(EMOJI.NEXT.id).setStyle(ButtonStyle.Success)
                            );
                            await interaction.update({ components: [newRow] });
                        } else {
                            this.player.pause();
                            const newRow = new ActionRowBuilder().addComponents(
                                new ButtonBuilder().setCustomId('btn_back').setEmoji(EMOJI.BACK.id).setStyle(ButtonStyle.Success),
                                new ButtonBuilder().setCustomId('btn_pause').setEmoji(EMOJI.PLAY.id).setStyle(ButtonStyle.Danger),
                                new ButtonBuilder().setCustomId('btn_next').setEmoji(EMOJI.NEXT.id).setStyle(ButtonStyle.Success)
                            );
                            await interaction.update({ components: [newRow] });
                        }
                    }
                } catch (e) {
                    console.error("Lỗi nút bấm:", e);
                }
            });

        } catch (error) {
            console.error(error);
            this.textChannel.send(`❌ Lỗi phát nhạc: ${song.title}. Bỏ qua...`);
            this.songs.shift();
            this.processQueue();
        }
    }

    skip() {
        this.player.stop();
    }

    stop() {
        this.songs = [];
        this.player.stop();
    }

    destroy() {
        this.songs = [];
        this.player.stop();
        if (this.collector) this.collector.stop();
        if (this.connection) this.connection.destroy();
        queues.delete(this.voiceChannel.guild.id);
    }
}

client.once(Events.ClientReady, async (c) => {
    console.log(`Bot đã online: ${c.user.tag}`);
    c.user.setActivity('MeoU không kêu meow meow', { type: ActivityType.Listening });

    try {
        const clientID = await play.getFreeClientID();
        await play.setToken({ soundcloud: { client_id: clientID } });
        console.log('[PLAY-DL] Đã cấu hình SoundCloud Client ID.');
    } catch (e) {
        console.error('⚠️ [PLAY-DL] Không thể lấy SoundCloud Client ID tự động.', e);
    }
});

client.on('messageCreate', async (message) => {
    if (message.author.bot || !message.content.startsWith(PREFIX)) return;
    if (!message.guild) return;

    const args = message.content.slice(PREFIX.length).trim().split(/ +/);
    const command = args.shift().toLowerCase();
    const query = args.join(' ');
    const guildId = message.guild.id;

    if (command === 'setvoice') {
        let targetChannel = message.mentions.channels.first();

        if (targetChannel) {
            guildSettings.set(guildId, targetChannel.id);
            return message.reply(`Đã cập nhật kênh ${targetChannel} làm kênh phát gọi bot nhạc`);
        } else {
            guildSettings.set(guildId, message.channel.id);
            return message.reply(`Đã cập nhật kênh ${message.channel} làm kênh phát gọi bot nhạc`);
        }
    }
    const allowedChannelId = guildSettings.get(guildId);
    if (allowedChannelId && allowedChannelId !== message.channel.id) {
        return; 
    }

    if (command === 'play' || command === 'p') {
        const voiceChannel = message.member.voice.channel;
        if (!voiceChannel) return message.reply('Bạn phải vào voice channel trước mới có thể phát nhạc!');
        
        let queue = queues.get(guildId);
        if (!queue) {
            queue = new MusicQueue(message.channel, voiceChannel);
            queues.set(guildId, queue);
            await queue.connect();
        }

        // Logic cũ: Nếu có query thì search
        if (query) {
            await queue.addSong(query, message);
        } else {
            // Logic mới: Nếu chỉ gõ .play thì báo user mở Dashboard
            message.reply('🤖 Đã vào phòng! Bạn có thể chọn nhạc từ Web Dashboard hoặc nhập tên bài để tìm kiếm.');
        }
    }

    if (command === 'skip' || command === 's') {
        const queue = queues.get(guildId);
        if (!queue || !queue.isPlaying) return message.reply('❌ Không có nhạc.');
        try {
            await message.react(EMOJI.SKIP_REACT.id);
        } catch (e) {
            message.reply(`${EMOJI.SKIP_REACT.full} Đã bỏ qua bài hát.`);
        }
        queue.skip();
    }

    if (command === 'stop' || command === 'leave') {
        const queue = queues.get(guildId);
        if (!queue) return message.reply('❌ Bot không có trong phòng.');
        queue.destroy();
        message.react('<a:bye:1469437719233953914>');
    }

    if (['queue', 'q', 'qu', 'que', 'queu'].includes(command)) {
        const queue = queues.get(guildId);
        if (!queue || queue.songs.length === 0) return message.reply('Hàng chờ trống.');

        const list = queue.songs.slice(0, 10).map((t, i) => 
            `${i === 0 ? '**Đang Phát** <a:playms:1469624582695551016> ' : `\`${i}.\``} ${t.title} - \`${formatDuration(t.duration)}\``
        ).join('\n\n');

        const embed = new EmbedBuilder()
            .setTitle('Hàng chờ nhạc <:scr:1469614485256933639>')
            .setDescription(`${list}\n${queue.songs.length > 10 ? '...' : ''}`)
            .setColor('Orange');
        message.channel.send({ embeds: [embed] });
    }
});

client.login(DISCORD_TOKEN);
