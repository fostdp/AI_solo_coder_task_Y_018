const canvas = document.getElementById('simulationCanvas');
const ctx = canvas.getContext('2d');

let isSimulating = false;
let animationId = null;
let currentConfigId = null;
let time = 0;
let totalErosion = 0;

let waveWorker = null;
let workerReady = false;
let latestForces = null;
let lastUpdateTime = 0;
const UPDATE_INTERVAL = 30;
let frameCount = 0;
let lastFPSUpdate = 0;
let currentFPS = 0;

class ParticlePool {
    constructor(maxSize = 500) {
        this.pool = [];
        this.active = [];
        this.maxSize = maxSize;
        this.stats = {
            created: 0,
            recycled: 0,
            maxActive: 0
        };
    }

    acquire() {
        if (this.active.length >= this.maxSize) {
            return null;
        }
        
        if (this.pool.length > 0) {
            this.stats.recycled++;
            const particle = this.pool.pop();
            this.active.push(particle);
            return particle;
        }
        
        this.stats.created++;
        const particle = {
            x: 0,
            y: 0,
            vx: 0,
            vy: 0,
            life: 0,
            maxLife: 0,
            size: 2,
            active: false
        };
        this.active.push(particle);
        this.stats.maxActive = Math.max(this.stats.maxActive, this.active.length);
        return particle;
    }

    release(particle) {
        particle.active = false;
        const idx = this.active.indexOf(particle);
        if (idx > -1) {
            this.active.splice(idx, 1);
        }
        this.pool.push(particle);
    }

    spawn(x, y, vx, vy, life, size = 2) {
        const particle = this.acquire();
        if (particle) {
            particle.x = x;
            particle.y = y;
            particle.vx = vx;
            particle.vy = vy;
            particle.life = life;
            particle.maxLife = life;
            particle.size = size;
            particle.active = true;
        }
        return particle;
    }

    updateAndFilter(bounds) {
        const toRelease = [];
        
        for (let i = this.active.length - 1; i >= 0; i--) {
            const p = this.active[i];
            
            p.x += p.vx;
            p.y += p.vy;
            p.vy += 0.05;
            p.life--;
            
            const inBounds = p.x >= bounds.minX && p.x <= bounds.maxX && 
                            p.y >= bounds.minY && p.y <= bounds.maxY;
            const isAlive = p.life > 0;
            
            if (!inBounds || !isAlive) {
                toRelease.push(p);
            }
        }
        
        toRelease.forEach(p => this.release(p));
        return toRelease.length;
    }

    clear() {
        this.pool.push(...this.active);
        this.active.forEach(p => p.active = false);
        this.active = [];
    }

    getStats() {
        return {
            ...this.stats,
            poolSize: this.pool.length,
            activeCount: this.active.length
        };
    }
}

const particlePool = new ParticlePool(500);

const waveHeightSlider = document.getElementById('waveHeight');
const wavePeriodSlider = document.getElementById('wavePeriod');
const sedimentSizeSlider = document.getElementById('sedimentSize');

const waveHeightValue = document.getElementById('waveHeightValue');
const wavePeriodValue = document.getElementById('wavePeriodValue');
const sedimentSizeValue = document.getElementById('sedimentSizeValue');

const waveEnergyDisplay = document.getElementById('waveEnergy');
const erosionRateDisplay = document.getElementById('erosionRate');
const totalErosionDisplay = document.getElementById('totalErosion');
const simTimeDisplay = document.getElementById('simTime');

const startBtn = document.getElementById('startBtn');
const resetBtn = document.getElementById('resetBtn');
const saveBtn = document.getElementById('saveBtn');
const historyPanel = document.getElementById('historyPanel');

let params = {
    waveHeight: 2,
    wavePeriod: 8,
    sedimentSize: 1
};

let shoreline = [];
let originalShoreline = [];

function initShoreline() {
    shoreline = [];
    for (let x = 0; x <= canvas.width; x += 5) {
        const baseHeight = canvas.height * 0.6;
        const variation = Math.sin(x * 0.02) * 20 + Math.sin(x * 0.05) * 10;
        shoreline.push({ x, y: baseHeight + variation });
    }
    originalShoreline = JSON.parse(JSON.stringify(shoreline));
}

function initWorker() {
    if (typeof Worker !== 'undefined') {
        try {
            waveWorker = new Worker('wave.worker.js');
            
            waveWorker.onmessage = function(e) {
                const { type, payload } = e.data;
                
                switch (type) {
                    case 'WORKER_READY':
                        workerReady = true;
                        console.log('Wave Worker 已就绪');
                        sendWorkerMessage('INIT', {
                            waveHeight: params.waveHeight,
                            wavePeriod: params.wavePeriod,
                            sedimentSize: params.sedimentSize
                        });
                        break;
                        
                    case 'INIT_COMPLETE':
                        console.log('Wave Worker 初始化完成');
                        break;
                        
                    case 'FORCES_RESULT':
                        latestForces = payload;
                        updateStatsFromWorker(payload);
                        break;
                        
                    case 'SHORELINE_UPDATED':
                        shoreline = payload.shoreline;
                        break;
                        
                    case 'TIME_UPDATED':
                        time = payload.time;
                        break;
                        
                    case 'REQUEST_CALCULATION':
                        requestForcesCalculation();
                        break;
                }
            };
            
            waveWorker.onerror = function(error) {
                console.error('Wave Worker 错误:', error);
            };
            
        } catch (e) {
            console.error('创建Worker失败:', e);
        }
    } else {
        console.warn('浏览器不支持Web Worker，使用同步计算');
    }
}

function sendWorkerMessage(type, payload) {
    if (waveWorker && workerReady) {
        waveWorker.postMessage({ type, payload });
    }
}

function requestForcesCalculation() {
    sendWorkerMessage('CALCULATE_FORCES', {
        shoreline: shoreline,
        canvasWidth: canvas.width
    });
}

function updateStatsFromWorker(data) {
    waveEnergyDisplay.textContent = data.waveEnergy.toFixed(2) + ' J/m';
    erosionRateDisplay.textContent = data.erosionRate.toFixed(4) + ' m/年';
    totalErosionDisplay.textContent = totalErosion.toFixed(2) + ' 米';
    simTimeDisplay.textContent = Math.floor(data.time / 60) + ' 天';
}

function drawSky() {
    const gradient = ctx.createLinearGradient(0, 0, 0, canvas.height * 0.6);
    gradient.addColorStop(0, '#87CEEB');
    gradient.addColorStop(1, '#E0F6FF');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, canvas.width, canvas.height * 0.6);
}

function drawSun() {
    ctx.beginPath();
    ctx.arc(100, 80, 40, 0, Math.PI * 2);
    const sunGradient = ctx.createRadialGradient(100, 80, 0, 100, 80, 40);
    sunGradient.addColorStop(0, '#FFE484');
    sunGradient.addColorStop(1, '#FFD700');
    ctx.fillStyle = sunGradient;
    ctx.fill();
}

function drawWater(localTime = 0) {
    const waterLevel = canvas.height * 0.55;
    
    ctx.beginPath();
    ctx.moveTo(0, waterLevel);
    
    for (let x = 0; x <= canvas.width; x++) {
        const wave1 = Math.sin(x * 0.02 + localTime * 0.05) * (params.waveHeight * 5);
        const wave2 = Math.sin(x * 0.04 + localTime * 0.08) * (params.waveHeight * 3);
        const wave3 = Math.sin(x * 0.01 + localTime * 0.03) * (params.waveHeight * 2);
        ctx.lineTo(x, waterLevel + wave1 + wave2 + wave3);
    }
    
    ctx.lineTo(canvas.width, canvas.height);
    ctx.lineTo(0, canvas.height);
    ctx.closePath();
    
    const waterGradient = ctx.createLinearGradient(0, waterLevel, 0, canvas.height);
    waterGradient.addColorStop(0, 'rgba(30, 144, 255, 0.8)');
    waterGradient.addColorStop(0.5, 'rgba(0, 100, 180, 0.9)');
    waterGradient.addColorStop(1, 'rgba(0, 60, 120, 1)');
    ctx.fillStyle = waterGradient;
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.6)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 5; i++) {
        ctx.beginPath();
        for (let x = 0; x <= canvas.width; x++) {
            const waveY = waterLevel + i * 15 + Math.sin(x * 0.02 + localTime * 0.05 + i) * (params.waveHeight * 3);
            if (x === 0) ctx.moveTo(x, waveY);
            else ctx.lineTo(x, waveY);
        }
        ctx.stroke();
    }
}

function drawShore() {
    ctx.beginPath();
    ctx.moveTo(shoreline[0].x, shoreline[0].y);
    
    for (let i = 1; i < shoreline.length; i++) {
        ctx.lineTo(shoreline[i].x, shoreline[i].y);
    }
    
    ctx.lineTo(canvas.width, canvas.height);
    ctx.lineTo(0, canvas.height);
    ctx.closePath();
    
    const shoreGradient = ctx.createLinearGradient(0, canvas.height * 0.55, 0, canvas.height);
    shoreGradient.addColorStop(0, '#C4A35A');
    shoreGradient.addColorStop(0.3, '#B8956E');
    shoreGradient.addColorStop(0.6, '#8B7355');
    shoreGradient.addColorStop(1, '#6B5344');
    ctx.fillStyle = shoreGradient;
    ctx.fill();

    ctx.strokeStyle = '#5D4E37';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(shoreline[0].x, shoreline[0].y);
    for (let i = 1; i < shoreline.length; i++) {
        ctx.lineTo(shoreline[i].x, shoreline[i].y);
    }
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 100, 100, 0.5)';
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(originalShoreline[0].x, originalShoreline[0].y);
    for (let i = 1; i < originalShoreline.length; i++) {
        ctx.lineTo(originalShoreline[i].x, originalShoreline[i].y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
}

function drawParticles() {
    const activeParticles = particlePool.active;
    for (let i = 0; i < activeParticles.length; i++) {
        const p = activeParticles[i];
        if (!p.active) continue;
        
        const alpha = Math.min(1, p.life / p.maxLife);
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(194, 178, 128, ${alpha})`;
        ctx.fill();
    }
}

function drawWaveImpact(localTime = 0) {
    const waterLevel = canvas.height * 0.55;
    
    if (latestForces && latestForces.forces) {
        latestForces.forces.forEach(f => {
            if (f.impact) {
                ctx.beginPath();
                ctx.arc(f.x, f.y, 3 + f.force * 2, 0, Math.PI * 2);
                ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
                ctx.fill();
            }
        });
    }
}

function drawFPSAndStats() {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
    ctx.fillRect(canvas.width - 80, 10, 70, 80);
    ctx.fillStyle = '#00FF00';
    ctx.font = 'bold 14px Arial';
    ctx.fillText(`FPS: ${currentFPS}`, canvas.width - 70, 32);
    ctx.fillStyle = '#FFA500';
    ctx.fillText(`粒子: ${particlePool.active.length}`, canvas.width - 70, 52);
    ctx.fillStyle = '#87CEEB';
    ctx.fillText(`池: ${particlePool.pool.length}`, canvas.width - 70, 72);
}

function draw(timestamp) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    
    drawSky();
    drawSun();
    drawWater(time);
    drawShore();
    drawParticles();
    drawWaveImpact(time);
    drawFPSAndStats();
    
    frameCount++;
    if (timestamp - lastFPSUpdate >= 1000) {
        currentFPS = frameCount;
        frameCount = 0;
        lastFPSUpdate = timestamp;
    }
}

function updateShorelineFromForces() {
    if (!latestForces) return;
    
    const erosionRate = latestForces.erosionRate;
    const erosionAmount = erosionRate * 0.01;
    totalErosion += erosionAmount;

    for (let i = 0; i < shoreline.length; i++) {
        const waveImpact = Math.sin(time * 0.05 + i * 0.1) * 0.5 + 0.5;
        shoreline[i].y += Math.max(0, erosionAmount * waveImpact * 2);
    }

    if (Math.random() < 0.3) {
        const idx = Math.floor(Math.random() * shoreline.length);
        const life = Math.max(50, Math.floor(100 / (params.sedimentSize + 0.5)));
        const size = Math.max(1.5, Math.min(4, params.sedimentSize));
        
        particlePool.spawn(
            shoreline[idx].x,
            shoreline[idx].y - Math.random() * 10,
            (Math.random() - 0.5) * 2,
            Math.random() * -1 - 0.5,
            life,
            size
        );
    }

    const bounds = {
        minX: -50,
        maxX: canvas.width + 50,
        minY: -50,
        maxY: canvas.height + 50
    };
    particlePool.updateAndFilter(bounds);
}

function animate(timestamp) {
    if (!isSimulating) return;

    if (timestamp - lastUpdateTime >= UPDATE_INTERVAL) {
        time++;
        requestForcesCalculation();
        updateShorelineFromForces();
        lastUpdateTime = timestamp;
        
        if (time % 300 === 0 && currentConfigId) {
            saveSnapshot();
        }
    }

    draw(timestamp);
    animationId = requestAnimationFrame(animate);
}

function startSimulation() {
    if (isSimulating) {
        isSimulating = false;
        startBtn.textContent = '继续模拟';
        if (animationId) cancelAnimationFrame(animationId);
    } else {
        isSimulating = true;
        startBtn.textContent = '暂停模拟';
        lastUpdateTime = performance.now();
        lastFPSUpdate = performance.now();
        frameCount = 0;
        animationId = requestAnimationFrame(animate);
    }
}

function resetSimulation() {
    isSimulating = false;
    startBtn.textContent = '开始模拟';
    if (animationId) cancelAnimationFrame(animationId);
    time = 0;
    totalErosion = 0;
    latestForces = null;
    
    particlePool.clear();
    
    initShoreline();
    
    waveEnergyDisplay.textContent = '0 J/m';
    erosionRateDisplay.textContent = '0 m/年';
    totalErosionDisplay.textContent = '0 米';
    simTimeDisplay.textContent = '0 天';
    
    draw(performance.now());
}

async function saveConfig() {
    try {
        const response = await fetch('/api/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                wave_height: params.waveHeight,
                wave_period: params.wavePeriod,
                sediment_size: params.sedimentSize
            })
        });
        const data = await response.json();
        currentConfigId = data.id;
        alert('配置保存成功！');
        loadHistory();
    } catch (error) {
        console.error('保存配置失败:', error);
    }
}

async function saveSnapshot() {
    if (!currentConfigId) return;
    try {
        const simulationTime = time / 60;
        await fetch('/api/snapshot', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                config_id: currentConfigId,
                time_step: time,
                simulation_time: simulationTime,
                shoreline_position: shoreline,
                erosion_rate: latestForces ? latestForces.erosionRate : 0,
                total_erosion: totalErosion
            })
        });
    } catch (error) {
        console.error('保存快照失败:', error);
    }
}

async function loadHistory() {
    try {
        const response = await fetch('/api/configs');
        const configs = await response.json();
        historyPanel.innerHTML = '';
        configs.forEach(config => {
            const item = document.createElement('div');
            item.className = 'history-item';
            item.innerHTML = `
                <div><strong>H: ${config.wave_height}m | T: ${config.wave_period}s | D: ${config.sediment_size}mm</strong></div>
                <div class="history-date">${new Date(config.created_at).toLocaleString()}</div>
            `;
            item.onclick = () => loadConfig(config);
            historyPanel.appendChild(item);
        });
    } catch (error) {
        console.error('加载历史失败:', error);
    }
}

function loadConfig(config) {
    params.waveHeight = config.wave_height;
    params.wavePeriod = config.wave_period;
    params.sedimentSize = config.sediment_size;
    currentConfigId = config.id;

    waveHeightSlider.value = params.waveHeight;
    wavePeriodSlider.value = params.wavePeriod;
    sedimentSizeSlider.value = params.sedimentSize;

    waveHeightValue.textContent = params.waveHeight.toFixed(1) + ' 米';
    wavePeriodValue.textContent = params.wavePeriod.toFixed(1) + ' 秒';
    sedimentSizeValue.textContent = params.sedimentSize.toFixed(1) + ' 毫米';

    sendWorkerMessage('SET_PARAMS', {
        waveHeight: params.waveHeight,
        wavePeriod: params.wavePeriod,
        sedimentSize: params.sedimentSize
    });
}

waveHeightSlider.addEventListener('input', (e) => {
    params.waveHeight = parseFloat(e.target.value);
    waveHeightValue.textContent = params.waveHeight.toFixed(1) + ' 米';
    sendWorkerMessage('SET_PARAMS', {
        waveHeight: params.waveHeight,
        wavePeriod: params.wavePeriod,
        sedimentSize: params.sedimentSize
    });
});

wavePeriodSlider.addEventListener('input', (e) => {
    params.wavePeriod = parseFloat(e.target.value);
    wavePeriodValue.textContent = params.wavePeriod.toFixed(1) + ' 秒';
    sendWorkerMessage('SET_PARAMS', {
        waveHeight: params.waveHeight,
        wavePeriod: params.wavePeriod,
        sedimentSize: params.sedimentSize
    });
});

sedimentSizeSlider.addEventListener('input', (e) => {
    params.sedimentSize = parseFloat(e.target.value);
    sedimentSizeValue.textContent = params.sedimentSize.toFixed(1) + ' 毫米';
    sendWorkerMessage('SET_PARAMS', {
        waveHeight: params.waveHeight,
        wavePeriod: params.wavePeriod,
        sedimentSize: params.sedimentSize
    });
});

startBtn.addEventListener('click', startSimulation);
resetBtn.addEventListener('click', resetSimulation);
saveBtn.addEventListener('click', saveConfig);

initShoreline();
initWorker();
draw(performance.now());
loadHistory();
