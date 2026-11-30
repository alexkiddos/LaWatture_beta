/* ============================================================================
   obd.js — lecture du SoC par un dongle OBD ELM327 en Bluetooth LE (Veepeak…)
   Repris de Roadbook VE (module OBD). Requêtes UDS écrites pour la Fiat 500e
   2020+ : BMS en 18DA44F1, réponse en 18DAF144 ; SoC = DID A010, capacité = A029.
   - Web Bluetooth : Chrome sur Android (ou Bluefy sur iPhone)
   - Calage BMS -> tableau de bord : couples (brut, TdB) saisis par l'utilisateur ;
     1 couple = décalage, 2+ couples écartés = droite (moindres carrés)
   - Capacité : Ah résiduels × tension nominale (brut) ÷ pente du calage (net)
   API : LWB.obd.connecter(onSoc, onEtat), deconnecter(), caler(tdb), reinitCalage(),
         infoCalage(), infoCapacite() -> { soh, brut, net|null }
   ========================================================================== */
(function (global) {
  'use strict';
  const { ls } = global.LWB;
  const INIT = ['ATZ', 'ATE0', 'ATL0', 'ATS0', 'ATH0', 'ATAL', 'ATSP7', 'ATCAF1', 'ATCP18', 'ATSHDA44F1',
    'ATFCSH18DA44F1', 'ATFCSD300000', 'ATFCSM1', 'ATCRA18DAF144', 'ATST64'];
  const SERVICES = [0xfff0, 0xffe0, 0x18f0, 'e7810a71-73ae-499d-8c15-faa9aef0c3f2'];
  const POLL_S = 30, CAL_MAX = 8, CAL_MIN_SPREAD = 10, CAP_MIN_SPREAD = 20, PACK_V = 352;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  class Elm {
    constructor() { this.buf = ''; this.waiter = null; this.queue = Promise.resolve(); }
    async connect() {
      this.device = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: SERVICES });
      this.device.addEventListener('gattserverdisconnected', () => this.onDisconnect && this.onDisconnect());
      const server = await this.device.gatt.connect();
      const services = [];
      for (const s of SERVICES) { try { services.push(await server.getPrimaryService(s)); } catch (_) {} }
      if (!services.length) throw new Error('Aucun service série BLE trouvé. Est-ce bien le dongle OBD ?');
      const onData = (e) => {
        this.buf += new TextDecoder().decode(e.target.value);
        if (this.buf.includes('>') && this.waiter) {
          const out = this.buf.slice(0, this.buf.indexOf('>'));
          this.buf = this.buf.slice(this.buf.indexOf('>') + 1);
          const w = this.waiter; this.waiter = null; w.resolve(out);
        }
      };
      await sleep(500);   // Android : laisser la pile GATT se stabiliser
      for (const svc of services) {
        const chars = await svc.getCharacteristics();
        const rx = chars.filter((c) => c.properties.notify || c.properties.indicate).sort((a, b) => /fff1|ffe1/i.test(b.uuid) - /fff1|ffe1/i.test(a.uuid));
        for (const c of rx) {
          for (let k = 0; k < 2 && !this.rx; k++) {
            try { c.addEventListener('characteristicvaluechanged', onData); await c.startNotifications(); this.rx = c; }
            catch (e) { c.removeEventListener('characteristicvaluechanged', onData); await sleep(400); }
          }
          if (this.rx) break;
        }
        if (!this.rx) continue;
        this.txCands = chars.filter((c) => c.properties.write || c.properties.writeWithoutResponse).sort((a, b) => /fff2|ffe1/i.test(b.uuid) - /fff2|ffe1/i.test(a.uuid));
        if (this.txCands.length) break;
        this.rx = null;
      }
      if (!this.rx || !this.txCands || !this.txCands.length) throw new Error('Caractéristiques RX/TX introuvables.');
      this.writeMode = null;
    }
    async writeChunk(chunk) {
      if (this.writeMode) return this.writeMode(chunk);
      const errors = [];
      for (const c of this.txCands) {
        const modes = [];
        if (c.properties.writeWithoutResponse) modes.push((d) => c.writeValueWithoutResponse(d));
        if (c.properties.write) modes.push((d) => c.writeValueWithResponse(d));
        modes.push((d) => c.writeValue(d));
        for (const fn of modes) {
          try { await fn(chunk); this.writeMode = fn; return; } catch (e) { errors.push(e.message); }
        }
      }
      throw new Error('Écriture impossible : ' + errors.join(' | '));
    }
    async write(str) {
      const bytes = new TextEncoder().encode(str);
      for (let i = 0; i < bytes.length; i += 20) await this.writeChunk(bytes.slice(i, i + 20));
    }
    send(cmd, timeout = 4000) {
      const run = async () => {
        this.buf = '';
        const p = new Promise((resolve, reject) => {
          this.waiter = { resolve };
          setTimeout(() => { if (this.waiter) { this.waiter = null; reject(new Error(`Pas de réponse à ${cmd}`)); } }, timeout);
        });
        await this.write(cmd + '\r');
        const raw = await p;
        return raw.replace(/\r/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
      };
      const r = this.queue.then(run, run);
      this.queue = r.catch(() => {});
      return r;
    }
    disconnect() { try { this.device && this.device.gatt.disconnect(); } catch (_) {} }
  }

  function parseUds(resp, did) {
    const lines = resp.toUpperCase().split('\n').map((l) => l.replace(/\s+/g, '')).filter((l) => l && !/^(SEARCHING|OK|BUSINIT|STOPPED)/.test(l));
    if (lines.some((l) => /NODATA|ERROR|UNABLE|\?/.test(l))) return null;
    let hex = '';
    for (const l of lines) { if (/^[0-9A-F]{3}$/.test(l)) continue; hex += l.replace(/^[0-9A-F]:/, ''); }
    const i = hex.indexOf('62' + did);
    if (i < 0) return null;
    const bytes = [];
    for (let k = i; k + 1 < hex.length; k += 2) bytes.push(parseInt(hex.substr(k, 2), 16));
    return bytes;
  }

  /* ------------------------------- Calage ------------------------------- */
  let cal = ls.get('obd_cal', []).filter((x) => isFinite(x.raw) && isFinite(x.tdb));
  function modele() {
    const n = cal.length;
    if (!n) return { a: 1, b: 0 };
    const raws = cal.map((x) => x.raw), spread = Math.max(...raws) - Math.min(...raws);
    if (n < 2 || spread < CAL_MIN_SPREAD) return { a: 1, b: cal.reduce((s, x) => s + (x.tdb - x.raw), 0) / n };
    const mx = raws.reduce((s, v) => s + v, 0) / n, my = cal.reduce((s, x) => s + x.tdb, 0) / n;
    let num = 0, den = 0;
    cal.forEach((x) => { num += (x.raw - mx) * (x.tdb - my); den += (x.raw - mx) ** 2; });
    const a = den > 0 ? num / den : 1;
    return { a, b: my - a * mx };
  }
  const corriger = (raw) => { const m = modele(); return Math.max(0, Math.min(100, m.a * raw + m.b)); };

  /* ------------------------------ Pilotage ------------------------------ */
  const elm = new Elm();
  let connecte = false, timer = null, lecture = false, dernierBrut = null, cbSoc = null, cbEtat = null;
  let cap = ls.get('obd_cap', null);

  async function lireSoc() {
    try { const s = parseUds(await elm.send('22A010', 5000), 'A010'); return s && s.length > 5 ? s[5] / 255 * 100 : null; }
    catch (e) { return null; }
  }
  async function lireCapacite() {
    try {
      const h = parseUds(await elm.send('22A029', 5000), 'A029');
      if (!h || h.length <= 9) return;
      const tot = ((h[6] << 8) | h[7]) / 10, res = ((h[8] << 8) | h[9]) / 10;
      if (!(tot > 0) || !(res > 0) || res > tot * 1.1) return;
      cap = { tot, res, ts: Date.now() }; ls.set('obd_cap', cap);
    } catch (e) { /* facultatif */ }
  }
  async function sonder() {
    if (!connecte || lecture) return;
    lecture = true;
    try {
      const raw = await lireSoc();
      if (raw === null) etat('Pas de réponse du BMS (contact mis ? dongle bien enfoncé ?)');
      else {
        dernierBrut = raw;
        const v = Math.round(corriger(raw) * 10) / 10;
        etat(`${v.toFixed(1).replace('.', ',')} % lu à ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })} (brut ${raw.toFixed(1).replace('.', ',')})`);
        if (cbSoc) cbSoc(v, raw);
      }
    } finally { lecture = false; }
  }
  const etat = (t) => { if (cbEtat) cbEtat(t, connecte); };
  elm.onDisconnect = () => {
    connecte = false; clearInterval(timer); timer = null;
    elm.rx = elm.txCands = elm.writeMode = null;
    etat('Déconnecté');
  };

  const api = {
    dispo: () => !!navigator.bluetooth,
    connecte: () => connecte,
    async connecter(onSoc, onEtat) {
      cbSoc = onSoc; cbEtat = onEtat;
      if (connecte) return;
      if (!navigator.bluetooth) { etat('Web Bluetooth indisponible : utilisez Chrome sur Android (ou Bluefy sur iPhone).'); return; }
      try {
        etat('Connexion…');
        await elm.connect();
        connecte = true;
        etat('Initialisation…');
        for (const c of INIT) { try { await elm.send(c, c === 'ATZ' ? 6000 : 3000); if (c === 'ATZ') await sleep(800); } catch (e) {} }
        await lireCapacite();
        await sonder();
        timer = setInterval(sonder, POLL_S * 1000);
      } catch (e) {
        connecte = false;
        etat(e.name === 'NotFoundError' ? '' : 'Connexion impossible : ' + e.message);
        elm.disconnect();
      }
    },
    deconnecter() { elm.disconnect(); },
    lireMaintenant: sonder,
    // Le tableau de bord affiche `tdb` % pour la dernière lecture brute
    caler(tdb) {
      if (dernierBrut === null) return 'Aucune lecture OBD récente.';
      if (!isFinite(tdb) || tdb < 0 || tdb > 100) return 'Valeur entre 0 et 100.';
      cal = cal.filter((x) => Math.abs(x.raw - dernierBrut) > 3);
      cal.push({ raw: Math.round(dernierBrut * 10) / 10, tdb });
      while (cal.length > CAL_MAX) cal.shift();
      ls.set('obd_cal', cal);
      if (cbSoc) cbSoc(Math.round(corriger(dernierBrut) * 10) / 10, dernierBrut);
      return null;
    },
    reinitCalage() { cal = []; ls.set('obd_cal', cal); },
    infoCalage() {
      if (!cal.length) return 'Pas de calage : SoC brut du BMS utilisé tel quel.';
      const m = modele();
      return m.a === 1 ? `Calage : ${cal.length} point(s), décalage ${m.b >= 0 ? '+' : ''}${m.b.toFixed(1)} pt`
        : `Calage : ${cal.length} points · TdB = ${m.a.toFixed(3)} × brut ${m.b >= 0 ? '+' : '−'} ${Math.abs(m.b).toFixed(1)}`;
    },
    infoCapacite() {
      if (!cap) return null;
      const brut = cap.res * PACK_V / 1000;
      const raws = cal.map((x) => x.raw), spread = raws.length ? Math.max(...raws) - Math.min(...raws) : 0;
      let net = null;
      if (cal.length >= 2 && spread >= CAP_MIN_SPREAD) { const a = modele().a; if (a >= 0.9 && a <= 1.6) net = Math.round(brut / a * 10) / 10; }
      return { soh: cap.res / cap.tot * 100, brut, net, ts: cap.ts };
    },
  };
  global.LWB.obd = api;
})(window);
