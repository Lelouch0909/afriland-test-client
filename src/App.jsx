import { useState, useRef } from 'react';
import './css/styles.css';

const GATEWAY_URL = import.meta.env.VITE_GATEWAY_URL || 'http://localhost:8080';

function App() {
  const [gatewayUrl, setGatewayUrl] = useState(GATEWAY_URL);
  const [gatewayStatus, setGatewayStatus] = useState({ state: 'idle', text: 'Gateway' });
  const [wsStatus, setWsStatus] = useState({ state: 'idle', text: 'WebSocket' });
  const [recStatus, setRecStatus] = useState({ state: 'idle', text: 'Micro' });
  
  const [phoneNumber, setPhoneNumber] = useState('+237600000000');
  const [isCallActive, setIsCallActive] = useState(false);
  const [audioResponses, setAudioResponses] = useState([]);
  const [logs, setLogs] = useState([]);
  const [stats, setStats] = useState({ chunks: 0, received: 0 });
  const [volume, setVolume] = useState({ db: '—', rms: '—', percent: 0 });
  
  const [activeTab, setActiveTab] = useState('call');
  
  // TTS Direct tab state
  const [ttsText, setTtsText] = useState("Bienvenue chez Afriland First Bank. Comment puis-je vous aider aujourd'hui ?");
  const [ttsLang, setTtsLang] = useState('fr');
  const [speakerWav, setSpeakerWav] = useState('/app/voices/afriland_reference.wav');
  const [ttsHistory, setTtsHistory] = useState([]);
  const [ttsLogs, setTtsLogs] = useState([]);
  
  const wsRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const audioContextRef = useRef(null);
  const analyserRef = useRef(null);
  const animationFrameRef = useRef(null);

  const addLog = (tag, message) => {
    const time = new Date().toLocaleTimeString('fr-FR');
    setLogs(prev => [...prev, { time, tag, message, id: Date.now() + Math.random() }]);
  };

  const addTtsLog = (tag, message) => {
    const time = new Date().toLocaleTimeString('fr-FR');
    setTtsLogs(prev => [...prev, { time, tag, message, id: Date.now() + Math.random() }]);
  };

  const pingGateway = async () => {
    setGatewayStatus({ state: 'wait', text: 'Verif...' });
    const endpoint = `${gatewayUrl}/actuator/health`;
    try {
      const r = await fetch(endpoint);
      setGatewayStatus({ 
        state: r.ok ? 'ok' : 'err', 
        text: r.ok ? 'Gateway OK' : `HTTP ${r.status}` 
      });
    } catch (e) {
      setGatewayStatus({ state: 'err', text: 'Hors ligne' });
    }
  };

  const startCall = async () => {
    if (isCallActive) return;

    addLog('INFO', `Démarrage appel vers ${phoneNumber}...`);
    setWsStatus({ state: 'wait', text: 'Connexion...' });

    const ws = new WebSocket(`${gatewayUrl.replace(/^http/, 'ws')}/api/v1/ingest/ws?phoneNumber=${encodeURIComponent(phoneNumber)}`);
    wsRef.current = ws;

    ws.onopen = async () => {
      addLog('WS', 'WebSocket connecté');
      setWsStatus({ state: 'ok', text: 'Connecté' });
      setIsCallActive(true);
      await startRecording();
    };

    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.type === 'audio' && msg.data) {
          const audioBlob = base64ToBlob(msg.data, 'audio/wav');
          const audioUrl = URL.createObjectURL(audioBlob);
          setAudioResponses(prev => [...prev, { url: audioUrl, id: Date.now() }]);
          setStats(prev => ({ ...prev, received: prev.received + 1 }));
          addLog('RECV', `Audio reçu (${(audioBlob.size / 1024).toFixed(1)} KB)`);
          playAudio(audioUrl);
        }
      } catch (err) {
        addLog('ERR', `Erreur parsing: ${err.message}`);
      }
    };

    ws.onerror = () => {
      addLog('ERR', 'Erreur WebSocket');
      setWsStatus({ state: 'err', text: 'Erreur' });
    };

    ws.onclose = () => {
      addLog('WS', 'WebSocket fermé');
      setWsStatus({ state: 'idle', text: 'Déconnecté' });
      stopRecording();
      setIsCallActive(false);
    };
  };

  const endCall = () => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    stopRecording();
    setIsCallActive(false);
  };

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mediaRecorder = new MediaRecorder(stream, { mimeType: 'audio/webm' });
      mediaRecorderRef.current = mediaRecorder;

      // Setup audio context for volume meter
      const audioContext = new AudioContext();
      audioContextRef.current = audioContext;
      const source = audioContext.createMediaStreamSource(stream);
      const analyser = audioContext.createAnalyser();
      analyserRef.current = analyser;
      analyser.fftSize = 256;
      source.connect(analyser);
      updateVolumeMeter();

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0 && wsRef.current?.readyState === WebSocket.OPEN) {
          const reader = new FileReader();
          reader.onloadend = () => {
            const base64 = reader.result.split(',')[1];
            wsRef.current.send(JSON.stringify({ type: 'audio', data: base64 }));
            setStats(prev => ({ ...prev, chunks: prev.chunks + 1 }));
          };
          reader.readAsDataURL(e.data);
        }
      };

      mediaRecorder.start(250);
      setRecStatus({ state: 'ok', text: 'Enregistrement' });
      addLog('AUDIO', 'Enregistrement démarré');
    } catch (err) {
      addLog('ERR', `Erreur micro: ${err.message}`);
      setRecStatus({ state: 'err', text: 'Erreur' });
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      mediaRecorderRef.current.stream.getTracks().forEach(t => t.stop());
      mediaRecorderRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }
    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
    setRecStatus({ state: 'idle', text: 'Micro' });
    setVolume({ db: '—', rms: '—', percent: 0 });
  };

  const updateVolumeMeter = () => {
    if (!analyserRef.current) return;
    const dataArray = new Uint8Array(analyserRef.current.frequencyBinCount);
    analyserRef.current.getByteFrequencyData(dataArray);
    const sum = dataArray.reduce((a, b) => a + b, 0);
    const avg = sum / dataArray.length;
    const rms = Math.sqrt(avg * avg / 255);
    const db = 20 * Math.log10(rms || 0.0001);
    const percent = Math.min(100, Math.max(0, (avg / 255) * 100));
    setVolume({ db: db.toFixed(1), rms: rms.toFixed(3), percent });
    animationFrameRef.current = requestAnimationFrame(updateVolumeMeter);
  };

  const playAudio = (url) => {
    const audio = new Audio(url);
    audio.play();
  };

  const base64ToBlob = (base64, mimeType) => {
    const bytes = atob(base64);
    const ab = new ArrayBuffer(bytes.length);
    const ia = new Uint8Array(ab);
    for (let i = 0; i < bytes.length; i++) {
      ia[i] = bytes.charCodeAt(i);
    }
    return new Blob([ab], { type: mimeType });
  };

  // TTS Direct functions
  const synthesizeDirect = async () => {
    addTtsLog('INFO', 'Synthèse en cours...');
    try {
      const res = await fetch(`${gatewayUrl}/sidecar/tts/synthesize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: ttsText,
          language: ttsLang,
          speaker_wav: speakerWav
        })
      });
      
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      
      const audioBlob = await res.blob();
      const audioUrl = URL.createObjectURL(audioBlob);
      setTtsHistory(prev => [{
        text: ttsText,
        url: audioUrl,
        lang: ttsLang,
        id: Date.now(),
        size: (audioBlob.size / 1024).toFixed(1)
      }, ...prev]);
      addTtsLog('OK', `Synthèse réussie (${(audioBlob.size / 1024).toFixed(1)} KB)`);
      playAudio(audioUrl);
    } catch (err) {
      addTtsLog('ERR', `Erreur: ${err.message}`);
    }
  };

  return (
    <div className="app">
      <header>
        <h1>Afriland — Test Client</h1>
        <p className="subtitle">Appel vocal WebSocket · TTS Sidecar</p>
      </header>

      <div className="page">
        {/* Configuration */}
        <div className="card">
          <div className="card-header">
            <span>Configuration</span>
            <div className="badge-group">
              <span className={`badge badge-${gatewayStatus.state}`}>
                <span className={`dot${gatewayStatus.state === 'wait' ? ' pulse' : ''}`}></span>
                {gatewayStatus.text}
              </span>
            </div>
          </div>
          <div className="card-body">
            <div className="field">
              <label>Gateway URL</label>
              <input 
                type="text" 
                value={gatewayUrl} 
                onChange={(e) => setGatewayUrl(e.target.value)}
              />
            </div>
            <div className="btn-row">
              <button className="btn btn-gray" onClick={pingGateway}>⚡ Ping Gateway</button>
            </div>
          </div>
        </div>

        {/* Tabs */}
        <nav className="tabs">
          <button 
            className={`tab ${activeTab === 'call' ? 'active' : ''}`}
            onClick={() => setActiveTab('call')}
          >
            📞 Appel Vocal (WebSocket)
          </button>
          <button 
            className={`tab ${activeTab === 'tts' ? 'active' : ''}`}
            onClick={() => setActiveTab('tts')}
          >
            🔊 TTS — Sidecar Direct
          </button>
        </nav>

        {/* Tab 1: Call */}
        {activeTab === 'call' && (
          <div className="tab-content active">
            <div className="card">
              <div className="card-header">
                <span>Appel Vocal</span>
                <div className="badge-group">
                  <span className={`badge badge-${wsStatus.state}`}>
                    <span className={`dot${wsStatus.state === 'wait' ? ' pulse' : ''}`}></span>
                    {wsStatus.text}
                  </span>
                  <span className={`badge badge-${recStatus.state}`}>
                    <span className={`dot${recStatus.state === 'wait' ? ' pulse' : ''}`}></span>
                    {recStatus.text}
                  </span>
                </div>
              </div>
              <div className="card-body">
                <div className="field">
                  <label>Numéro de téléphone</label>
                  <input 
                    type="text" 
                    value={phoneNumber}
                    onChange={(e) => setPhoneNumber(e.target.value)}
                    disabled={isCallActive}
                  />
                </div>
                <div className="btn-row">
                  <button 
                    className="btn btn-green" 
                    onClick={startCall}
                    disabled={isCallActive}
                  >
                    📞 Appeler
                  </button>
                  <button 
                    className="btn btn-red" 
                    onClick={endCall}
                    disabled={!isCallActive}
                  >
                    📵 Raccrocher
                  </button>
                </div>

                <div className="meter-container">
                  <div className="meter">
                    <div className="meter-bar" style={{ width: `${volume.percent}%` }}></div>
                  </div>
                  <div className="meter-info">
                    <span>Volume: <span>{volume.db}</span></span>
                    <span>RMS: <span>{volume.rms}</span></span>
                  </div>
                </div>

                <div className="stats">
                  <div>Chunks envoyés: <span className="stat-value">{stats.chunks}</span></div>
                  <div>Audio reçus: <span className="stat-value">{stats.received}</span></div>
                </div>
              </div>
            </div>

            <div className="panels">
              <div className="panel">
                <div className="panel-header">
                  <span>Audio Reçu (Réponses)</span>
                  <span className="badge badge-idle">{audioResponses.length}</span>
                </div>
                <div className="panel-body">
                  {audioResponses.length === 0 ? (
                    <div className="empty-state">Les réponses audio apparaîtront ici...</div>
                  ) : (
                    audioResponses.map(audio => (
                      <div key={audio.id} className="audio-item">
                        <audio controls src={audio.url} />
                      </div>
                    ))
                  )}
                </div>
              </div>
              <div className="panel">
                <div className="panel-header">Logs</div>
                <div className="panel-body log-box">
                  {logs.map(log => (
                    <div key={log.id} className="log-entry">
                      <span className="time">{log.time}</span>
                      <span className={`tag tag-${log.tag.toLowerCase()}`}>[{log.tag}]</span>
                      {log.message}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Tab 2: TTS Direct */}
        {activeTab === 'tts' && (
          <div className="tab-content active">
            <div className="card">
              <div className="card-header">
                <span>Synthèse Directe — via Gateway</span>
                <span className="badge badge-idle"><span className="dot"></span>Prêt</span>
              </div>
              <div className="card-body">
                <div className="field">
                  <label>Texte à synthétiser</label>
                  <textarea 
                    value={ttsText}
                    onChange={(e) => setTtsText(e.target.value)}
                    rows={3}
                  />
                </div>
                <div className="row">
                  <div className="field">
                    <label>Langue</label>
                    <select value={ttsLang} onChange={(e) => setTtsLang(e.target.value)}>
                      <option value="fr">Français</option>
                      <option value="en">English</option>
                      <option value="es">Español</option>
                      <option value="pt">Português</option>
                      <option value="de">Deutsch</option>
                    </select>
                  </div>
                  <div className="field">
                    <label>Voix de référence (WAV)</label>
                    <input 
                      type="text" 
                      value={speakerWav}
                      onChange={(e) => setSpeakerWav(e.target.value)}
                    />
                  </div>
                </div>
                <div className="btn-row">
                  <button className="btn btn-green" onClick={synthesizeDirect}>▶ Synthétiser</button>
                  <button className="btn btn-gray" onClick={() => setTtsHistory([])}>Effacer</button>
                </div>
              </div>
            </div>

            {/* History */}
            <div className="card">
              <div className="card-header">
                <span>Historique</span>
                <span className="badge badge-idle">{ttsHistory.length}</span>
              </div>
              <div className="card-body">
                {ttsHistory.length === 0 ? (
                  <div className="empty-state">Aucune synthèse effectuée...</div>
                ) : (
                  <div className="history-list">
                    {ttsHistory.map(item => (
                      <div key={item.id} className="history-item">
                        <div className="history-text">{item.text}</div>
                        <div className="history-meta">
                          {item.lang} · {item.size} KB
                        </div>
                        <audio controls src={item.url} />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* TTS Logs */}
            <div className="card">
              <div className="card-header">
                <span>Logs TTS Direct</span>
                <button className="btn btn-gray btn-sm" onClick={() => setTtsLogs([])}>Effacer</button>
              </div>
              <div className="card-body log-container">
                <div className="log-box">
                  {ttsLogs.map(log => (
                    <div key={log.id} className="log-entry">
                      <span className="time">{log.time}</span>
                      <span className={`tag tag-${log.tag.toLowerCase()}`}>[{log.tag}]</span>
                      {log.message}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default App;
