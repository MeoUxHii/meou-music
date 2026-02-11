let allSongs = [];
let activeGuildId = null;

// 1. Tải danh sách nhạc khi trang web mở
async function fetchLibrary() {
    try {
        const res = await fetch('/api/library');
        allSongs = await res.json();
        renderLibrary(allSongs);
    } catch (e) {
        document.getElementById('library-list').innerHTML = '<div class="empty-state">Lỗi kết nối Server!</div>';
    }
}

// 2. Vẽ danh sách nhạc ra màn hình
function renderLibrary(songs) {
    const container = document.getElementById('library-list');
    if (songs.length === 0) {
        container.innerHTML = '<div class="empty-state">Không tìm thấy bài hát nào.</div>';
        return;
    }

    container.innerHTML = songs.map(s => `
        <div class="song-item">
            <span class="song-title">${s.title}</span>
            <button class="btn-add" onclick="addToQueue('${s.id}')" title="Thêm vào hàng chờ">+</button>
        </div>
    `).join('');
}

// 3. Tìm kiếm
function filterLibrary() {
    const query = document.getElementById('search-box').value.toLowerCase();
    const filtered = allSongs.filter(s => s.title.toLowerCase().includes(query));
    renderLibrary(filtered);
}

// 4. Cập nhật trạng thái Bot (2 giây/lần)
async function updateStatus() {
    try {
        const res = await fetch('/api/status');
        const data = await res.json();
        const statusBadge = document.getElementById('connection-status');
        const playerCard = document.getElementById('player-card');
        const queueList = document.getElementById('queue-list');

        if (data.length === 0) {
            statusBadge.textContent = "Chưa kết nối Bot";
            statusBadge.className = "badge disconnected";
            activeGuildId = null;
            playerCard.className = "card empty";
            playerCard.innerHTML = `
                <div class="disc-animation" style="animation:none">💤</div>
                <div class="info"><h3>Bot đang rảnh</h3><p>Bot chưa vào phòng voice nào.</p></div>
            `;
            queueList.innerHTML = '<div class="empty-state">Hàng chờ trống</div>';
            return;
        }

        // Lấy server đầu tiên (nếu sau này bạn scale nhiều server thì cần làm menu chọn)
        const g = data[0];
        activeGuildId = g.guildId;
        
        statusBadge.textContent = `Online: ${g.guildName}`;
        statusBadge.className = "badge connected";

        // Render Player
        if (g.current) {
            playerCard.className = "card playing";
            playerCard.innerHTML = `
                <div class="disc-animation">💿</div>
                <div class="info">
                    <h3>${g.current.title}</h3>
                    <p>Nguồn: ${g.current.isDrive ? 'Google Drive' : 'SoundCloud'}</p>
                </div>
                <button class="btn-skip" onclick="skip()">⏭️ Skip</button>
            `;
        } else {
            playerCard.className = "card";
            playerCard.innerHTML = `
                <div class="disc-animation" style="animation:none">⏸️</div>
                <div class="info"><h3>Đang chờ bài tiếp theo...</h3></div>
            `;
        }

        // Render Queue
        if (g.queue.length > 0) {
            queueList.innerHTML = g.queue.map((s, i) => `
                <div class="queue-item">#${i+1}. ${s.title}</div>
            `).join('');
        } else {
            queueList.innerHTML = '<div class="empty-state">Hàng chờ trống</div>';
        }

    } catch (e) {
        console.error("Lỗi cập nhật status:", e);
    }
}

// 5. Actions
async function addToQueue(songId) {
    if (!activeGuildId) return alert('⚠️ Bot chưa vào phòng Voice! Hãy gõ lệnh .play trên Discord trước.');
    
    // Hiệu ứng nút bấm
    const btn = event.target;
    btn.style.backgroundColor = "#faa61a"; // Màu vàng cam load
    
    try {
        await fetch('/api/add', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ guildId: activeGuildId, songId: songId })
        });
        btn.innerHTML = "✓";
        btn.style.backgroundColor = "#43b581"; // Xanh lá success
        setTimeout(() => {
            btn.innerHTML = "+";
            btn.style.backgroundColor = ""; // Reset
        }, 1000);
        updateStatus(); // Update ngay lập tức
    } catch (e) {
        alert('Lỗi thêm bài hát');
    }
}

async function skip() {
    if (activeGuildId) {
        await fetch('/api/skip', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ guildId: activeGuildId })
        });
        updateStatus();
    }
}
async function refreshLibrary() {
    const btn = document.getElementById('btn-refresh');
    
    // Hiệu ứng xoay xoay cho chuyên nghiệp
    btn.style.transition = "transform 1s";
    btn.style.transform = "rotate(360deg)";
    
    try {
        // Gọi bot quét lại nhạc
        const res = await fetch('/api/refresh', { method: 'POST' });
        const data = await res.json();
        
        if (data.success) {
            // Quét xong thì tải lại danh sách hiển thị
            await fetchLibrary();
            // Reset hiệu ứng xoay
            setTimeout(() => { btn.style.transform = "rotate(0deg)"; }, 1000);
        }
    } catch (e) {
        alert('Lỗi kết nối tới Bot!');
    }
}
// Khởi chạy
fetchLibrary();
setInterval(updateStatus, 2000); // Polling mỗi 2 giây
updateStatus();