class WavePhysicsSolver {
    constructor() {
        this.rho = 1025;
        this.g = 9.81;
        this.k = 0.0001;
        this.waveHeight = 2;
        this.wavePeriod = 8;
        this.sedimentSize = 1;
        this.time = 0;
    }

    calculateWaveEnergy(waveHeight, wavePeriod) {
        const clampedHeight = Math.max(0.1, Math.min(10, waveHeight));
        const clampedPeriod = Math.max(1, Math.min(30, wavePeriod));
        const energy = 0.125 * this.rho * this.g * clampedHeight * clampedHeight * clampedPeriod;
        return Math.max(0, Math.min(1e6, energy));
    }

    calculateErosionRate(waveEnergy, sedimentSize) {
        const clampedEnergy = Math.max(0, Math.min(1e6, waveEnergy));
        const clampedSize = Math.max(0.1, Math.min(100, sedimentSize));
        const erosionRate = this.k * clampedEnergy / Math.sqrt(clampedSize);
        return Math.max(0, Math.min(100, erosionRate));
    }

    calculateWaveForce(x, shorelineY, waterLevel = 300) {
        const wave1 = Math.sin(x * 0.02 + this.time * 0.05) * (this.waveHeight * 5);
        const wave2 = Math.sin(x * 0.04 + this.time * 0.08) * (this.waveHeight * 3);
        const wave3 = Math.sin(x * 0.01 + this.time * 0.03) * (this.waveHeight * 2);
        const waveY = waterLevel + wave1 + wave2 + wave3;

        const impactDepth = Math.max(0, waveY - shorelineY);
        const force = impactDepth * this.waveHeight * 0.1;
        
        return {
            force: force,
            waveY: waveY,
            impact: impactDepth > 0
        };
    }

    calculateShorelineForces(shoreline, canvasWidth) {
        const waveEnergy = this.calculateWaveEnergy(this.waveHeight, this.wavePeriod);
        const erosionRate = this.calculateErosionRate(waveEnergy, this.sedimentSize);
        
        const forces = [];
        const step = Math.floor(shoreline.length / 10);
        
        for (let i = 0; i < shoreline.length; i += Math.max(1, step)) {
            const point = shoreline[i];
            const waveForce = this.calculateWaveForce(point.x, point.y);
            forces.push({
                index: i,
                x: point.x,
                y: point.y,
                force: waveForce.force * erosionRate * 0.01,
                waveY: waveForce.waveY,
                impact: waveForce.impact
            });
        }

        return {
            forces: forces,
            waveEnergy: waveEnergy,
            erosionRate: erosionRate,
            time: this.time
        };
    }

    updateShoreline(shoreline, erosionRate, deltaTime = 1) {
        const erosionAmount = erosionRate * deltaTime * 0.01;
        const newShoreline = shoreline.map(point => ({ ...point }));

        for (let i = 0; i < newShoreline.length; i++) {
            const waveImpact = Math.sin(this.time * 0.05 + i * 0.1) * 0.5 + 0.5;
            newShoreline[i].y += Math.max(0, erosionAmount * waveImpact * 2);
        }

        return newShoreline;
    }

    setParams(waveHeight, wavePeriod, sedimentSize) {
        this.waveHeight = waveHeight;
        this.wavePeriod = wavePeriod;
        this.sedimentSize = sedimentSize;
    }

    incrementTime(amount = 1) {
        this.time += amount;
    }
}

const solver = new WavePhysicsSolver();
let isCalculating = false;
let updateInterval = null;

self.onmessage = function(e) {
    const { type, payload } = e.data;

    switch (type) {
        case 'INIT':
            solver.setParams(payload.waveHeight, payload.wavePeriod, payload.sedimentSize);
            self.postMessage({ type: 'INIT_COMPLETE' });
            break;

        case 'SET_PARAMS':
            solver.setParams(payload.waveHeight, payload.wavePeriod, payload.sedimentSize);
            break;

        case 'CALCULATE_FORCES':
            if (!isCalculating) {
                isCalculating = true;
                const result = solver.calculateShorelineForces(payload.shoreline, payload.canvasWidth);
                solver.incrementTime();
                self.postMessage({ type: 'FORCES_RESULT', payload: result });
                isCalculating = false;
            }
            break;

        case 'UPDATE_SHORELINE':
            const newShoreline = solver.updateShoreline(payload.shoreline, payload.erosionRate, payload.deltaTime);
            self.postMessage({ type: 'SHORELINE_UPDATED', payload: { shoreline: newShoreline } });
            break;

        case 'START_AUTO_UPDATE':
            if (updateInterval) clearInterval(updateInterval);
            updateInterval = setInterval(() => {
                self.postMessage({ type: 'REQUEST_CALCULATION' });
            }, payload.interval || 16);
            break;

        case 'STOP_AUTO_UPDATE':
            if (updateInterval) {
                clearInterval(updateInterval);
                updateInterval = null;
            }
            break;

        case 'STEP':
            solver.incrementTime(payload.amount || 1);
            self.postMessage({ type: 'TIME_UPDATED', payload: { time: solver.time } });
            break;
    }
};

self.postMessage({ type: 'WORKER_READY' });
