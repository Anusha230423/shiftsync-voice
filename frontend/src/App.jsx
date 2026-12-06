import React, { useEffect, useMemo, useRef, useState } from "react";

const DEFAULT_API_BASE =
  import.meta.env.VITE_API_BASE_URL || "https://shiftsync-voice-backend-943416212574.asia-south1.run.app";

const SAMPLE_HANDOFF =
  "Bay 4 ka scanner kharab hai, Ravi ko high priority assign karo. Kitchen la paneer stock kammiya irukku, evening shift ku order podunga.";

export default function App() {
  const [apiBase, setApiBase] = useState(DEFAULT_API_BASE);
  const [shiftId, setShiftId] = useState("shift-evening-01");
  const [transcript, setTranscript] = useState("");
  const [agentReply, setAgentReply] = useState(
    "Ready for shift handover. Speak or type updates, or ask what needs attention first."
  );
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [listening, setListening] = useState(false);
  const [speakReply, setSpeakReply] = useState(true);
  const [noiseOn, setNoiseOn] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");

  const recognitionRef = useRef(null);
  const noiseCtxRef = useRef(null);

  const cleanBase = useMemo(() => apiBase.replace(/\/+$/, ""), [apiBase]);

  const speakText = (text) => {
    if (!speakReply || typeof window === "undefined" || !("speechSynthesis" in window)) {
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.rate = 1.02;
    window.speechSynthesis.speak(utter);
  };

  const fetchItems = async (targetShift = shiftId) => {
    try {
      const res = await fetch(
        `${cleanBase}/api/handoffs/${encodeURIComponent(targetShift)}/items`
      );
      if (!res.ok) return;
      const data = await res.json();
      setItems(Array.isArray(data.items) ? data.items : []);
    } catch {
      // Ignore transient network errors while polling
    }
  };

  useEffect(() => {
    fetchItems(shiftId);
    const timer = setInterval(() => fetchItems(shiftId), 4000);
    return () => clearInterval(timer);
  }, [cleanBase, shiftId]);

  // Simulated ambient warehouse/kitchen noise using Web Audio API
  const toggleAmbientNoise = () => {
    if (noiseOn) {
      if (noiseCtxRef.current) {
        noiseCtxRef.current.close();
        noiseCtxRef.current = null;
      }
      setNoiseOn(false);
      return;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const bufferSize = ctx.sampleRate * 2;
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.04;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.connect(ctx.destination);
    source.start();
    noiseCtxRef.current = ctx;
    setNoiseOn(true);
  };

  const toggleVoiceCapture = () => {
    const SpeechRec =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      setStatusMsg(
        "Browser speech recognition is unavailable here; type or paste your handoff text and click Send to Agent."
      );
      return;
    }

    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    const rec = new SpeechRec();
    rec.lang = "en-IN";
    rec.interimResults = true;
    rec.continuous = true;

    rec.onresult = (event) => {
      let combined = "";
      for (let i = 0; i < event.results.length; i++) {
        combined += event.results[i][0].transcript + " ";
      }
      setTranscript(combined.trim());
    };

    rec.onerror = () => {
      setListening(false);
      setStatusMsg("Mic capture stopped. You can edit the transcript or type directly.");
    };

    rec.onend = () => {
      setListening(false);
    };

    recognitionRef.current = rec;
    rec.start();
    setListening(true);
    setStatusMsg("Listening... speak your shift updates clearly.");
  };

  const sendTurn = async (customText) => {
    const textToSend = (customText ?? transcript).trim();
    if (!textToSend) return;

    setLoading(true);
    setStatusMsg("Processing with ShiftSync Voice agent...");
    try {
      const res = await fetch(`${cleanBase}/api/handoff/turn`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shift_id: shiftId,
          user_id: "shift-lead",
          message: textToSend,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Request failed");
      }
      const reply = data.reply || "Updated shift handoff.";
      setAgentReply(reply);
      speakText(reply);
      if (!customText) setTranscript("");
      setStatusMsg("Shift board updated.");
      await fetchItems(shiftId);
    } catch (err) {
      setStatusMsg(`Error: ${err.message}`);
    } finally {
      setLoading(false);
    }
  };

  const urgentItems = items.filter(
    (x) =>
      x.priority === "high" ||
      x.category === "urgent_issue" ||
      x.category === "sla_delay"
  );
  const stockItems = items.filter((x) => x.category === "stock_alert");
  const taskItems = items.filter(
    (x) =>
      x.category !== "stock_alert" &&
      !(
        x.priority === "high" ||
        x.category === "urgent_issue" ||
        x.category === "sla_delay"
      )
  );

  return (
    <div className="container">
      <div className="topbar">
        <div>
          <h1 style={{ margin: 0, fontSize: 24 }}>ShiftSync Voice</h1>
          <div className="muted">
            Voice-Driven Shift Handover Agent • Gemini + Google ADK + Cloud Run + Firestore
          </div>
        </div>
        <div className="row">
          <input
            type="text"
            value={shiftId}
            onChange={(e) => setShiftId(e.target.value)}
            placeholder="Shift ID"
            style={{ width: 165 }}
          />
          <input
            type="text"
            value={apiBase}
            onChange={(e) => setApiBase(e.target.value)}
            placeholder="Backend URL"
            style={{ width: 250 }}
          />
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h2>Voice & Shift Handover Console</h2>
          <div className="row" style={{ marginBottom: 10 }}>
            <button
              className={listening ? "danger" : ""}
              onClick={toggleVoiceCapture}
              type="button"
            >
              {listening ? "Stop Mic" : "Start Voice Capture"}
            </button>
            <button
              className="secondary"
              onClick={toggleAmbientNoise}
              type="button"
            >
              {noiseOn ? "Stop Floor Noise" : "Simulate Floor Noise"}
            </button>
            <button
              className="secondary"
              onClick={() => setSpeakReply((v) => !v)}
              type="button"
            >
              {speakReply ? "Spoken Read-Back: ON" : "Spoken Read-Back: OFF"}
            </button>
          </div>

          <textarea
            value={transcript}
            onChange={(e) => setTranscript(e.target.value)}
            placeholder="Speak into the mic or type shift handover updates, equipment issues, delays, or stock alerts..."
          />

          <div className="row" style={{ marginTop: 10 }}>
            <button
              onClick={() => sendTurn()}
              disabled={loading || !transcript.trim()}
              type="button"
            >
              {loading ? "Processing..." : "Send Handoff Update"}
            </button>
            <button
              className="secondary"
              onClick={() => setTranscript(SAMPLE_HANDOFF)}
              type="button"
            >
              Load Code-Switched Sample
            </button>
            <button
              className="secondary"
              onClick={() =>
                sendTurn("What is urgent right now for the incoming shift?")
              }
              disabled={loading}
              type="button"
            >
              Ask Urgent Briefing
            </button>
          </div>

          {statusMsg && (
            <div className="muted" style={{ marginTop: 8 }}>
              {statusMsg}
            </div>
          )}

          <div className="reply-box">
            <div className="muted" style={{ marginBottom: 4 }}>
              Agent Read-Back Summary
            </div>
            <div>{agentReply}</div>
          </div>
        </div>

        <div className="card">
          <h2>Unit Economics & ROI Snapshot</h2>
          <p className="muted" style={{ marginTop: 0 }}>
            Estimated per 2-minute shift handover on serverless Google Cloud:
          </p>
          <div className="item-card">
            <strong>~$0.01–$0.03</strong>
            <div className="muted">Estimated Gemini + Cloud Run + Firestore cost per handoff</div>
          </div>
          <div className="item-card">
            <strong>~10–15 mins saved per shift</strong>
            <div className="muted">
              Replaces manual end-of-shift typing (~15–22 supervisor hrs/month across 3 shifts/day)
            </div>
          </div>
          <div className="item-card">
            <strong>Code-Switched + Noisy Floor Ready</strong>
            <div className="muted">
              Normalizes Hinglish, Tanglish, and Kanglish floor updates into structured owners & priorities
            </div>
          </div>
        </div>
      </div>

      <div className="grid-3">
        <div className="card">
          <h3>Urgent & SLA Alerts ({urgentItems.length})</h3>
          {urgentItems.length === 0 ? (
            <div className="muted">No high-priority alerts logged yet.</div>
          ) : (
            urgentItems.map((item) => (
              <div key={item.id} className="item-card">
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <strong>{item.title}</strong>
                  <span className={`badge ${item.priority || "high"}`}>
                    {item.priority || "high"}
                  </span>
                </div>
                <div className="muted" style={{ marginTop: 6 }}>
                  Owner: {item.owner} • Zone: {item.location_or_zone}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="card">
          <h3>Tasks & Follow-Ups ({taskItems.length})</h3>
          {taskItems.length === 0 ? (
            <div className="muted">No standard tasks logged yet.</div>
          ) : (
            taskItems.map((item) => (
              <div key={item.id} className="item-card">
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <strong>{item.title}</strong>
                  <span className={`badge ${item.priority || "medium"}`}>
                    {item.priority || "medium"}
                  </span>
                </div>
                <div className="muted" style={{ marginTop: 6 }}>
                  Owner: {item.owner} • Zone: {item.location_or_zone}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="card">
          <h3>Stock Alerts ({stockItems.length})</h3>
          {stockItems.length === 0 ? (
            <div className="muted">No low-stock items logged yet.</div>
          ) : (
            stockItems.map((item) => (
              <div key={item.id} className="item-card">
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <strong>{item.title}</strong>
                  <span className={`badge ${item.priority || "medium"}`}>
                    {item.priority || "medium"}
                  </span>
                </div>
                <div className="muted" style={{ marginTop: 6 }}>
                  Owner: {item.owner} • Zone: {item.location_or_zone}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}