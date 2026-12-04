import { supabase, ICE_SERVERS } from './config.js';

export class WebRTCVoiceManager {
  constructor({ onSpeakingChange, onPeerListChange, onToast }) {
    this.onSpeakingChange = onSpeakingChange || (() => {});
    this.onPeerListChange = onPeerListChange || (() => {});
    this.onToast = onToast || (() => {});

    this.campaignId = null;
    this.userId = null;
    this.channel = null;
    this.localStream = null;
    this.isJoined = false;
    this.isMuted = false;

    // Push-to-Talk state
    this.pttEnabled = false;
    this.pttKeyCode = 'Space';
    this.pttKeyLabel = 'Space';
    this.isRebindingPtt = false;

    // Peers: userId -> { pc, audioEl, gainNode, analyser, volume }
    this.peers = new Map();
    this.audioCtx = null;
    this.localAnalyser = null;
    this._vadTimer = null;

    this._bindUI();
  }

  _bindUI() {
    this.joinBtn = document.getElementById('btn-voice-join');
    this.leaveBtn = document.getElementById('btn-voice-leave');
    this.muteBtn = document.getElementById('btn-voice-mute');
    this.statusDot = document.getElementById('voice-status-dot');
    this.pttCheckbox = document.getElementById('chk-ptt-enabled');
    this.pttKeyBtn = document.getElementById('btn-ptt-key');
    this.pttKeyLabelEl = document.getElementById('ptt-key-label');
    this.pttBannerEl = document.getElementById('ptt-hold-banner');
    this.pttBannerKeyEl = document.getElementById('ptt-banner-key');

    this.joinBtn?.addEventListener('click', () => this.joinRoom());
    this.leaveBtn?.addEventListener('click', () => this.leaveRoom());
    this.muteBtn?.addEventListener('click', () => this.toggleMute());

    this.pttCheckbox?.addEventListener('change', (e) => {
      this.pttEnabled = e.target.checked;
      if (this.pttEnabled) {
        this.pttBannerEl?.classList.remove('hidden');
        this._applyTrackEnabled(false);
      } else {
        this.pttBannerEl?.classList.add('hidden');
        this._applyTrackEnabled(!this.isMuted);
      }
    });

    this.pttKeyBtn?.addEventListener('click', () => {
      this.isRebindingPtt = true;
      if (this.pttKeyLabelEl) this.pttKeyLabelEl.textContent = 'Press key...';
    });

    window.addEventListener('keydown', (e) => {
      if (this.isRebindingPtt) {
        e.preventDefault();
        this.pttKeyCode = e.code;
        this.pttKeyLabel = e.key === ' ' ? 'Space' : e.key.toUpperCase();
        if (this.pttKeyLabelEl) this.pttKeyLabelEl.textContent = this.pttKeyLabel;
        if (this.pttBannerKeyEl) this.pttBannerKeyEl.textContent = this.pttKeyLabel;
        this.isRebindingPtt = false;
        return;
      }

      if (!this.pttEnabled || !this.isJoined) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
      if (e.code === this.pttKeyCode && !e.repeat) {
        this._applyTrackEnabled(true);
      }
    });

    window.addEventListener('keyup', (e) => {
      if (!this.pttEnabled || !this.isJoined) return;
      if (e.code === this.pttKeyCode) {
        this._applyTrackEnabled(false);
      }
    });
  }

  configure(campaignId, userId) {
    this.campaignId = campaignId;
    this.userId = userId;
  }

  async joinRoom() {
    if (!this.campaignId || !this.userId || this.isJoined) return;

    try {
      this.localStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        },
        video: false
      });
    } catch (err) {
      this.onToast(`Microphone access denied: ${err.message}`);
      return;
    }

    this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const localSrc = this.audioCtx.createMediaStreamSource(this.localStream);
    this.localAnalyser = this.audioCtx.createAnalyser();
    this.localAnalyser.fftSize = 256;
    localSrc.connect(this.localAnalyser);

    this.isJoined = true;
    this.isMuted = false;
    this._applyTrackEnabled(!this.pttEnabled);

    this.joinBtn?.classList.add('hidden');
    this.leaveBtn?.classList.remove('hidden');
    if (this.muteBtn) {
      this.muteBtn.disabled = false;
      this.muteBtn.textContent = '🎤 Mute';
    }
    this.statusDot?.classList.replace('offline', 'online');

    // Subscribe to Supabase Realtime Broadcast channel voice:<campaign_id>
    this.channel = supabase.channel(`voice:${this.campaignId}`, {
      config: {
        broadcast: { self: false }
      }
    });

    this.channel
      .on('broadcast', { event: 'voice-signal' }, ({ payload }) => {
        this._handleSignal(payload);
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          this._sendSignal({ type: 'join', from: this.userId });
        }
      });

    this._startVadMonitor();
    this.onToast('Joined party voice channel.');
  }

  async leaveRoom() {
    if (this._vadTimer) {
      clearInterval(this._vadTimer);
      this._vadTimer = null;
    }

    if (this.channel) {
      this._sendSignal({ type: 'leave', from: this.userId });
      await supabase.removeChannel(this.channel);
      this.channel = null;
    }

    for (const [peerId] of this.peers) {
      this._cleanupPeer(peerId);
    }
    this.peers.clear();

    if (this.localStream) {
      this.localStream.getTracks().forEach((t) => t.stop());
      this.localStream = null;
    }

    if (this.audioCtx) {
      await this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
      this.localAnalyser = null;
    }

    if (this.userId) {
      this.onSpeakingChange(this.userId, false);
    }

    this.isJoined = false;
    this.joinBtn?.classList.remove('hidden');
    this.leaveBtn?.classList.add('hidden');
    if (this.muteBtn) this.muteBtn.disabled = true;
    this.statusDot?.classList.replace('online', 'offline');
    this.onPeerListChange([]);
  }

  toggleMute() {
    if (!this.isJoined) return;
    this.isMuted = !this.isMuted;
    if (!this.pttEnabled) {
      this._applyTrackEnabled(!this.isMuted);
    }
    if (this.muteBtn) {
      this.muteBtn.textContent = this.isMuted ? '🔇 Unmute' : '🎤 Mute';
    }
  }

  setPeerVolume(peerUserId, volume0to1) {
    const peer = this.peers.get(peerUserId);
    if (peer) {
      peer.volume = volume0to1;
      if (peer.audioEl) {
        peer.audioEl.volume = Math.max(0, Math.min(1, volume0to1));
      }
    }
  }

  hasConnectedPeer(peerUserId) {
    return this.peers.has(peerUserId);
  }

  _applyTrackEnabled(enabled) {
    if (!this.localStream) return;
    this.localStream.getAudioTracks().forEach((track) => {
      track.enabled = enabled;
    });
  }

  _sendSignal(payload) {
    if (!this.channel) return;
    this.channel.send({
      type: 'broadcast',
      event: 'voice-signal',
      payload
    });
  }

  async _handleSignal(msg) {
    if (!msg || msg.from === this.userId) return;
    if (msg.to && msg.to !== this.userId) return;

    const peerId = msg.from;

    if (msg.type === 'join') {
      // Existing participant initiates SDP Offer to newcomer
      const pc = this._createPeerConnection(peerId);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this._sendSignal({
        type: 'offer',
        from: this.userId,
        to: peerId,
        sdp: pc.localDescription
      });
    } else if (msg.type === 'offer') {
      const pc = this._createPeerConnection(peerId);
      await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      this._sendSignal({
        type: 'answer',
        from: this.userId,
        to: peerId,
        sdp: pc.localDescription
      });
    } else if (msg.type === 'answer') {
      const peer = this.peers.get(peerId);
      if (peer?.pc) {
        await peer.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
      }
    } else if (msg.type === 'ice' && msg.candidate) {
      const peer = this.peers.get(peerId);
      if (peer?.pc) {
        await peer.pc.addIceCandidate(new RTCIceCandidate(msg.candidate)).catch(() => {});
      }
    } else if (msg.type === 'leave') {
      this._cleanupPeer(peerId);
      this.peers.delete(peerId);
      this.onSpeakingChange(peerId, false);
      this.onPeerListChange([...this.peers.keys()]);
    }
  }

  _createPeerConnection(peerId) {
    if (this.peers.has(peerId)) {
      this._cleanupPeer(peerId);
    }

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

    if (this.localStream) {
      this.localStream.getTracks().forEach((track) => {
        pc.addTrack(track, this.localStream);
      });
    }

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this._sendSignal({
          type: 'ice',
          from: this.userId,
          to: peerId,
          candidate: event.candidate
        });
      }
    };

    pc.ontrack = (event) => {
      const [remoteStream] = event.streams;
      if (!remoteStream) return;

      const audioEl = new Audio();
      audioEl.srcObject = remoteStream;
      audioEl.autoplay = true;
      audioEl.volume = 1.0;
      audioEl.play().catch(() => {});

      let analyser = null;
      if (this.audioCtx) {
        try {
          const src = this.audioCtx.createMediaStreamSource(remoteStream);
          analyser = this.audioCtx.createAnalyser();
          analyser.fftSize = 256;
          src.connect(analyser);
        } catch (err) {
          console.warn('Remote analyser setup warning:', err);
        }
      }

      const existing = this.peers.get(peerId) || { pc, volume: 1.0 };
      existing.audioEl = audioEl;
      existing.analyser = analyser;
      this.peers.set(peerId, existing);
      this.onPeerListChange([...this.peers.keys()]);
    };

    pc.onconnectionstatechange = () => {
      if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) {
        this._cleanupPeer(peerId);
        this.peers.delete(peerId);
        this.onSpeakingChange(peerId, false);
        this.onPeerListChange([...this.peers.keys()]);
      }
    };

    this.peers.set(peerId, { pc, audioEl: null, analyser: null, volume: 1.0 });
    this.onPeerListChange([...this.peers.keys()]);
    return pc;
  }

  _cleanupPeer(peerId) {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    if (peer.audioEl) {
      peer.audioEl.pause();
      peer.audioEl.srcObject = null;
    }
    if (peer.pc) {
      peer.pc.close();
    }
  }

  _startVadMonitor() {
    const buf = new Uint8Array(128);
    const computeLevel = (analyser) => {
      if (!analyser) return 0;
      analyser.getByteFrequencyData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i];
      return sum / buf.length;
    };

    this._vadTimer = setInterval(() => {
      if (this.localAnalyser && this.userId) {
        const trackActive = this.localStream?.getAudioTracks().some((t) => t.enabled);
        const speaking = Boolean(trackActive) && computeLevel(this.localAnalyser) > 16;
        this.onSpeakingChange(this.userId, speaking);
      }

      for (const [peerId, peer] of this.peers.entries()) {
        const speaking = computeLevel(peer.analyser) > 16;
        this.onSpeakingChange(peerId, speaking);
      }
    }, 120);
  }
}
