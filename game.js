import { initializeApp } from "firebase/app";
import { getDatabase, ref, onValue, set, onDisconnect, update, push } from "firebase/database";

// Firebase конфигурация (ваша)
const firebaseConfig = {
    apiKey: "AIzaSyBmT6Vt3dFhJL4YgXLZnzdxoN9kLQDybMI",
    authDomain: "support-22563.firebaseapp.com",
    projectId: "support-22563",
    storageBucket: "support-22563.firebasestorage.app",
    messagingSenderId: "247573206957",
    appId: "1:247573206957:web:eb69c95c765c0eca5b7324",
    measurementId: "G-5H4XNVKX3E"
};

// Инициализация Firebase
const app = initializeApp(firebaseConfig);
const database = getDatabase(app);

// Игровые переменные
const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');
let playerId = null;
let playerName = "Игрок";
let playerColor = `hsl(${Math.random() * 360}, 70%, 55%)`;
let players = new Map(); // id -> { snake, color, name, score, rtcConnection }
let foods = [];
let mySnake = null;
let myDirection = 'RIGHT';
let myScore = 0;
let gameLoop = null;
let lastMoveTime = 0;
const MOVE_INTERVAL = 150;
const GRID_SIZE = 20;
const CELL_SIZE = 30;
const GAME_WIDTH = 600;
const GAME_HEIGHT = 400;
const GRID_WIDTH = GAME_WIDTH / CELL_SIZE;
const GRID_HEIGHT = GAME_HEIGHT / CELL_SIZE;

// WebRTC соединения
const peerConnections = new Map(); // playerId -> RTCPeerConnection
let dataChannels = new Map(); // playerId -> RTCDataChannel

// DOM элементы
const connectionStatus = document.getElementById('connectionStatus');
const statusDot = document.querySelector('.status-dot');
const scoresDiv = document.getElementById('scores');
const playerNameInput = document.getElementById('playerName');
const gameOverModal = document.getElementById('gameOverModal');
const finalScoreSpan = document.getElementById('finalScore');
const onlineCountSpan = document.getElementById('onlineCount');

// Генерация уникального ID
playerId = localStorage.getItem('playerId');
if (!playerId) {
    playerId = 'player_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    localStorage.setItem('playerId', playerId);
}

// Инициализация змейки
function initSnake() {
    const startX = Math.floor(Math.random() * (GRID_WIDTH - 10)) + 5;
    const startY = Math.floor(Math.random() * (GRID_HEIGHT - 5)) + 2;
    return [
        { x: startX, y: startY },
        { x: startX - 1, y: startY },
        { x: startX - 2, y: startY }
    ];
}

// Создание WebRTC соединения
async function createPeerConnection(targetPlayerId) {
    const configuration = {
        iceServers: [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: 'stun:stun1.l.google.com:19302' }
        ]
    };
    
    const pc = new RTCPeerConnection(configuration);
    peerConnections.set(targetPlayerId, pc);
    
    // Создание data channel
    const dc = pc.createDataChannel('game');
    dataChannels.set(targetPlayerId, dc);
    
    setupDataChannel(dc, targetPlayerId);
    
    // Обработка ICE кандидатов
    pc.onicecandidate = (event) => {
        if (event.candidate) {
            // Отправка кандидата через Firebase
            const candidateRef = ref(database, `candidates/${targetPlayerId}/${playerId}`);
            set(candidateRef, {
                candidate: event.candidate,
                from: playerId,
                to: targetPlayerId
            });
        }
    };
    
    // Создание offer
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    
    // Отправка offer через Firebase
    const offerRef = ref(database, `offers/${targetPlayerId}/${playerId}`);
    await set(offerRef, {
        offer: offer,
        from: playerId,
        to: targetPlayerId
    });
    
    return pc;
}

// Настройка data channel
function setupDataChannel(dc, targetPlayerId) {
    dc.onopen = () => {
        console.log(`Data channel opened with ${targetPlayerId}`);
        // Отправка своей змейки при подключении
        dc.send(JSON.stringify({
            type: 'init',
            snake: mySnake,
            color: playerColor,
            name: playerName,
            score: myScore
        }));
    };
    
    dc.onmessage = (event) => {
        const data = JSON.parse(event.data);
        handleGameData(data, targetPlayerId);
    };
    
    dc.onclose = () => {
        console.log(`Data channel closed with ${targetPlayerId}`);
        players.delete(targetPlayerId);
        peerConnections.delete(targetPlayerId);
        dataChannels.delete(targetPlayerId);
        updateScoreboard();
    };
}

// Обработка входящих данных
function handleGameData(data, fromPlayerId) {
    switch(data.type) {
        case 'init':
            players.set(fromPlayerId, {
                snake: data.snake,
                color: data.color,
                name: data.name,
                score: data.score
            });
            updateScoreboard();
            break;
        case 'move':
            const player = players.get(fromPlayerId);
            if (player) {
                player.snake = data.snake;
                player.score = data.score;
                updateScoreboard();
            }
            break;
        case 'food':
            if (!foods.some(f => f.x === data.food.x && f.y === data.food.y)) {
                foods.push(data.food);
            }
            break;
        case 'gameOver':
            players.delete(fromPlayerId);
            updateScoreboard();
            break;
    }
}

// Отправка данных всем
function broadcastGameData(data) {
    for (let [id, dc] of dataChannels) {
        if (dc.readyState === 'open') {
            dc.send(JSON.stringify(data));
        }
    }
}

// Игровой движок
function gameTick() {
    if (!mySnake) return;
    
    const now = Date.now();
    if (now - lastMoveTime < MOVE_INTERVAL) return;
    lastMoveTime = now;
    
    // Движение
    const head = mySnake[0];
    let newHead = { ...head };
    
    switch(myDirection) {
        case 'RIGHT': newHead.x++; break;
        case 'LEFT': newHead.x--; break;
        case 'UP': newHead.y--; break;
        case 'DOWN': newHead.y++; break;
    }
    
    mySnake.unshift(newHead);
    
    // Проверка еды
    let ateFood = false;
    for (let i = 0; i < foods.length; i++) {
        if (foods[i].x === newHead.x && foods[i].y === newHead.y) {
            ateFood = true;
            foods.splice(i, 1);
            myScore += 10;
            // Создание новой еды
            const newFood = {
                x: Math.floor(Math.random() * GRID_WIDTH),
                y: Math.floor(Math.random() * GRID_HEIGHT),
                createdBy: playerId
            };
            foods.push(newFood);
            broadcastGameData({ type: 'food', food: newFood });
            break;
        }
    }
    
    if (!ateFood) {
        mySnake.pop();
    }
    
    // Проверка коллизий
    if (checkCollisions()) {
        gameOver();
        return;
    }
    
    // Отправка своего состояния
    broadcastGameData({
        type: 'move',
        snake: mySnake,
        score: myScore
    });
    
    drawGame();
}

// Проверка коллизий
function checkCollisions() {
    if (!mySnake) return true;
    const head = mySnake[0];
    
    // Стены
    if (head.x < 0 || head.x >= GRID_WIDTH || head.y < 0 || head.y >= GRID_HEIGHT) {
        return true;
    }
    
    // Своё тело
    for (let i = 1; i < mySnake.length; i++) {
        if (mySnake[i].x === head.x && mySnake[i].y === head.y) {
            return true;
        }
    }
    
    // Другие игроки
    for (let [id, player] of players) {
        for (let segment of player.snake) {
            if (segment.x === head.x && segment.y === head.y) {
                return true;
            }
        }
    }
    
    return false;
}

// Конец игры
function gameOver() {
    if (gameLoop) clearInterval(gameLoop);
    broadcastGameData({ type: 'gameOver' });
    finalScoreSpan.textContent = myScore;
    gameOverModal.style.display = 'flex';
    
    // Удаление из Firebase
    const playerRef = ref(database, `players/${playerId}`);
    set(playerRef, null);
}

// Отрисовка
function drawGame() {
    ctx.clearRect(0, 0, GAME_WIDTH, GAME_HEIGHT);
    
    // Сетка
    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    for (let i = 0; i <= GRID_WIDTH; i++) {
        ctx.beginPath();
        ctx.moveTo(i * CELL_SIZE, 0);
        ctx.lineTo(i * CELL_SIZE, GAME_HEIGHT);
        ctx.stroke();
        ctx.moveTo(0, i * CELL_SIZE);
        ctx.lineTo(GAME_WIDTH, i * CELL_SIZE);
        ctx.stroke();
    }
    
    // Еда
    foods.forEach(food => {
        ctx.fillStyle = '#ff4444';
        ctx.beginPath();
        ctx.arc(food.x * CELL_SIZE + CELL_SIZE/2, food.y * CELL_SIZE + CELL_SIZE/2, CELL_SIZE/2 - 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ff8888';
        ctx.beginPath();
        ctx.arc(food.x * CELL_SIZE + CELL_SIZE/2, food.y * CELL_SIZE + CELL_SIZE/2, CELL_SIZE/4, 0, Math.PI * 2);
        ctx.fill();
    });
    
    // Своя змейка
    if (mySnake) {
        mySnake.forEach((segment, index) => {
            const x = segment.x * CELL_SIZE;
            const y = segment.y * CELL_SIZE;
            ctx.fillStyle = playerColor;
            ctx.fillRect(x + 1, y + 1, CELL_SIZE - 2, CELL_SIZE - 2);
            
            if (index === 0) {
                ctx.fillStyle = 'white';
                ctx.beginPath();
                ctx.arc(x + CELL_SIZE * 0.7, y + CELL_SIZE * 0.3, 4, 0, Math.PI * 2);
                ctx.arc(x + CELL_SIZE * 0.3, y + CELL_SIZE * 0.3, 4, 0, Math.PI * 2);
                ctx.fill();
                ctx.fillStyle = 'black';
                ctx.beginPath();
                ctx.arc(x + CELL_SIZE * 0.7, y + CELL_SIZE * 0.3, 2, 0, Math.PI * 2);
                ctx.arc(x + CELL_SIZE * 0.3, y + CELL_SIZE * 0.3, 2, 0, Math.PI * 2);
                ctx.fill();
            }
        });
    }
    
    // Другие змейки
    for (let [id, player] of players) {
        player.snake.forEach((segment, index) => {
            const x = segment.x * CELL_SIZE;
            const y = segment.y * CELL_SIZE;
            ctx.fillStyle = player.color;
            ctx.fillRect(x + 1, y + 1, CELL_SIZE - 2, CELL_SIZE - 2);
        });
    }
}

// Обновление таблицы
function updateScoreboard() {
    const allPlayers = [{ id: playerId, name: playerName, score: myScore, color: playerColor }];
    for (let [id, player] of players) {
        allPlayers.push({ id, name: player.name, score: player.score, color: player.color });
    }
    allPlayers.sort((a,b) => b.score - a.score);
    
    scoresDiv.innerHTML = allPlayers.map(p => `
        <div class="score-item ${p.id === playerId ? 'current' : ''}">
            <div class="score-name">
                <span class="score-color" style="background: ${p.color}"></span>
                <span>${p.name || p.id.substr(0, 8)}</span>
                ${p.id === playerId ? ' (Вы)' : ''}
            </div>
            <span>${p.score}</span>
        </div>
    `).join('');
}

// Firebase: отслеживание новых игроков
function setupFirebase() {
    const playersRef = ref(database, 'players');
    
    onValue(playersRef, (snapshot) => {
        const playersData = snapshot.val();
        const onlineCount = playersData ? Object.keys(playersData).length : 0;
        onlineCountSpan.textContent = onlineCount;
        
        if (playersData) {
            for (let [id, data] of Object.entries(playersData)) {
                if (id !== playerId && !peerConnections.has(id)) {
                    // Новый игрок - создаем соединение
                    createPeerConnection(id);
                }
            }
        }
    });
    
    // Регистрация себя
    const myPlayerRef = ref(database, `players/${playerId}`);
    set(myPlayerRef, {
        name: playerName,
        color: playerColor,
        timestamp: Date.now()
    });
    
    // Авто-удаление при отключении
    onDisconnect(myPlayerRef).remove();
    
    // Отслеживание offer'ов
    const offersRef = ref(database, `offers/${playerId}`);
    onValue(offersRef, async (snapshot) => {
        const offers = snapshot.val();
        if (offers) {
            for (let [fromId, offerData] of Object.entries(offers)) {
                if (!peerConnections.has(fromId)) {
                    await handleOffer(fromId, offerData.offer);
                }
            }
        }
    });
    
    // Отслеживание кандидатов
    const candidatesRef = ref(database, `candidates/${playerId}`);
    onValue(candidatesRef, (snapshot) => {
        const candidates = snapshot.val();
        if (candidates) {
            for (let [fromId, candidateData] of Object.entries(candidates)) {
                const pc = peerConnections.get(fromId);
                if (pc && candidateData.candidate) {
                    pc.addIceCandidate(new RTCIceCandidate(candidateData.candidate));
                }
            }
        }
    });
}

// Обработка входящего offer
async function handleOffer(fromId, offer) {
    const configuration = {
        iceServers: [
            { urls: 'stun:stun.l.google.com:19302' }
        ]
    };
    
    const pc = new RTCPeerConnection(configuration);
    peerConnections.set(fromId, pc);
    
    pc.ondatachannel = (event) => {
        const dc = event.channel;
        dataChannels.set(fromId, dc);
        setupDataChannel(dc, fromId);
    };
    
    pc.onicecandidate = (event) => {
        if (event.candidate) {
            const candidateRef = ref(database, `candidates/${fromId}/${playerId}`);
            set(candidateRef, {
                candidate: event.candidate,
                from: playerId,
                to: fromId
            });
        }
    };
    
    await pc.setRemoteDescription(new RTCSessionDescription(offer));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    
    const answerRef = ref(database, `answers/${fromId}/${playerId}`);
    set(answerRef, {
        answer: answer,
        from: playerId,
        to: fromId
    });
}

// Управление
function sendDirection(direction) {
    const opposite = { 'UP': 'DOWN', 'DOWN': 'UP', 'LEFT': 'RIGHT', 'RIGHT': 'LEFT' };
    if (myDirection !== opposite[direction]) {
        myDirection = direction;
    }
}

// Инициализация
function init() {
    mySnake = initSnake();
    myDirection = 'RIGHT';
    myScore = 0;
    
    // Начальная еда
    for (let i = 0; i < 3; i++) {
        foods.push({
            x: Math.floor(Math.random() * GRID_WIDTH),
            y: Math.floor(Math.random() * GRID_HEIGHT)
        });
    }
    
    // Запуск игрового цикла
    gameLoop = setInterval(gameTick, MOVE_INTERVAL);
    
    // Настройка Firebase
    setupFirebase();
    
    // Обновление имени
    playerNameInput.value = localStorage.getItem('playerName') || 'Игрок';
    playerNameInput.addEventListener('change', () => {
        playerName = playerNameInput.value || 'Игрок';
        localStorage.setItem('playerName', playerName);
        const myPlayerRef = ref(database, `players/${playerId}/name`);
        set(myPlayerRef, playerName);
    });
    
    // Управление
    document.addEventListener('keydown', (e) => {
        const key = e.key;
        if (key === 'ArrowUp') sendDirection('UP');
        else if (key === 'ArrowDown') sendDirection('DOWN');
        else if (key === 'ArrowLeft') sendDirection('LEFT');
        else if (key === 'ArrowRight') sendDirection('RIGHT');
    });
    
    document.querySelectorAll('.ctrl-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const dir = btn.getAttribute('data-dir');
            sendDirection(dir);
        });
    });
    
    connectionStatus.innerHTML = '<span class="status-dot connected"></span> В игре';
    statusDot.classList.add('connected');
}

// Запуск
init();
