import RealtimeKitClient from '@cloudflare/realtimekit';

const root = document.querySelector('[data-live-room]');
if (root) {
  const joinButton = root.querySelector('[data-live-join]');
  const microphoneButton = root.querySelector('[data-live-microphone]');
  const cameraButton = root.querySelector('[data-live-camera]');
  const screenButton = root.querySelector('[data-live-screen]');
  const handButton = root.querySelector('[data-live-hand]');
  const audioUnlockButton = root.querySelector('[data-live-audio-unlock]');
  const leaveButton = root.querySelector('[data-live-leave]');
  const endForm = root.querySelector('[data-live-end-form]');
  const endDialog = root.querySelector('[data-live-end-dialog]');
  const endCancelButton = root.querySelector('[data-live-end-cancel]');
  const endConfirmButton = root.querySelector('[data-live-end-confirm]');
  const feedback = root.querySelector('[data-live-feedback]');
  const errorMessage = root.querySelector('[data-live-error]');
  const statusLabel = root.querySelector('[data-room-status-label]');
  const roomIndicator = root.querySelector('[data-room-indicator]');
  const participantCount = root.querySelector('[data-participant-count]');
  const handStatus = root.querySelector('[data-live-hand-status]');
  const videoGrid = root.querySelector('[data-video-grid]');
  const localTile = root.querySelector('[data-local-tile]');
  const localMedia = root.querySelector('[data-local-media]');
  const localAudioStatus = root.querySelector('[data-local-audio-status]');
  const localHandBadge = root.querySelector('[data-local-hand-badge]');
  const isHost = root.dataset.isHost === 'true';
  const teacherName = (root.dataset.teacherName || '').trim().toLocaleLowerCase();

  let meeting = null;
  let localVideo = null;
  let handRaised = false;
  let screenSharing = false;
  let ending = false;
  let leaving = false;
  let audioPlaybackBlocked = false;
  const videoTiles = new Map();
  const remoteAudio = new Map();
  const watchedParticipants = new Set();
  const raisedHands = new Map();

  function setFeedback(message) {
    if (feedback) feedback.textContent = message;
  }

  function showError(message) {
    if (!errorMessage) return;
    errorMessage.textContent = message;
    errorMessage.hidden = false;
  }

  function clearError() {
    if (!errorMessage) return;
    errorMessage.textContent = '';
    errorMessage.hidden = true;
  }

  function setConnectionStatus(message, state = '') {
    if (statusLabel) statusLabel.textContent = message;
    if (roomIndicator) {
      roomIndicator.classList.toggle('is-connected', state === 'connected');
      roomIndicator.classList.toggle('is-connecting', state === 'connecting');
      roomIndicator.classList.toggle('is-ended', state === 'ended');
    }
  }

  function updateParticipantCount() {
    if (!participantCount) return;
    const count = meeting ? meeting.participants.joined.toArray().length + 1 : 0;
    participantCount.textContent = `${count} ${count === 1 ? 'person' : 'people'} in lesson`;
  }

  function renderRaisedHands() {
    if (localHandBadge) localHandBadge.hidden = !handRaised;
    for (const entry of videoTiles.values()) {
      if (!entry.local && !entry.screenShare && entry.handBadge) {
        entry.handBadge.hidden = !raisedHands.has(entry.participant.id);
      }
    }
    if (!handStatus) return;
    const names = [...raisedHands.values()];
    if (handRaised) names.unshift('You');
    handStatus.hidden = names.length === 0;
    if (names.length === 1) {
      handStatus.textContent = `✋ ${names[0]} has their hand up.`;
    } else if (names.length > 1) {
      handStatus.textContent = `✋ Hands raised: ${names.join(', ')}.`;
    } else {
      handStatus.textContent = '';
    }
  }

  function showAudioPlaybackHelp() {
    audioPlaybackBlocked = true;
    if (audioUnlockButton) audioUnlockButton.hidden = false;
    setFeedback('You are connected, but lesson sound needs your permission. Choose “Enable lesson sound” to hear your teacher.');
  }

  function setPlaceholder(tile, visible) {
    const placeholder = tile?.querySelector('.learning-live-placeholder');
    if (placeholder) placeholder.hidden = !visible;
  }

  function createVideoElement(name) {
    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.setAttribute('aria-label', name);
    return video;
  }

  function makeTile(participant, local, screenShare = false) {
    const identity = local ? 'self' : participant.id;
    const key = `${identity}:${screenShare ? 'screen' : 'camera'}`;
    if (videoTiles.has(key)) return videoTiles.get(key);

    if (local && !screenShare) {
      return { key, participant, tile: localTile, media: localMedia, video: localVideo, local, screenShare };
    }

    const displayName = participant.name || (local ? 'You' : 'Participant');
    const isTeacher = !local && !screenShare && (participant.isHost
      || (Boolean(teacherName) && participant.name?.trim().toLocaleLowerCase() === teacherName));
    const tile = document.createElement('article');
    tile.className = `learning-live-tile${local ? ' is-local' : ''}${screenShare ? ' is-screen-share' : ''}${isTeacher ? ' is-teacher' : ''}`;
    tile.dataset.participantId = identity;
    const media = document.createElement('div');
    media.className = 'learning-live-media';
    const placeholder = document.createElement('div');
    placeholder.className = 'learning-live-placeholder';
    const avatar = document.createElement('span');
    avatar.className = 'learning-live-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = displayName
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0] || '')
      .join('')
      .toUpperCase();
    const placeholderText = document.createElement('span');
    placeholderText.textContent = screenShare ? 'Screen share is off' : 'Camera is off';
    placeholder.append(avatar, placeholderText);
    const name = document.createElement('span');
    name.className = 'learning-live-name';
    name.textContent = screenShare ? `${displayName} — shared screen` : displayName;
    const audioStatus = document.createElement('span');
    audioStatus.className = 'learning-live-media-status';
    audioStatus.textContent = participant.audioEnabled ? '🎙 Mic on' : '🔇 Mic off';
    const handBadge = document.createElement('span');
    handBadge.className = 'learning-live-hand-badge';
    handBadge.textContent = '✋';
    handBadge.hidden = true;
    handBadge.setAttribute('aria-hidden', 'true');
    const video = createVideoElement(screenShare ? `Screen shared by ${displayName}` : `Video from ${displayName}`);
    media.append(video);
    tile.append(media, placeholder, audioStatus, handBadge, name);
    if (isTeacher) videoGrid.prepend(tile);
    else videoGrid.append(tile);
    const entry = { key, participant, tile, media, video, local, screenShare, audioStatus, handBadge, registered: false };
    videoTiles.set(key, entry);
    return entry;
  }

  function removeTile(key) {
    const entry = videoTiles.get(key);
    if (!entry) return;
    if (entry.registered) {
      if (entry.screenShare) entry.participant.deregisterScreenshareVideoElement(entry.video);
      else entry.participant.deregisterVideoElement(entry.video);
    }
    entry.tile.remove();
    videoTiles.delete(key);
  }

  function syncParticipantVideo(participant) {
    const entry = makeTile(participant, false);
    if (!entry.registered) {
      participant.registerVideoElement(entry.video);
      entry.registered = true;
    }
    setPlaceholder(entry.tile, !participant.videoEnabled);
    if (entry.audioStatus) entry.audioStatus.textContent = participant.audioEnabled ? '🎙 Mic on' : '🔇 Mic off';
    if (entry.handBadge) entry.handBadge.hidden = !raisedHands.has(participant.id);
  }

  function watchParticipant(participant) {
    if (watchedParticipants.has(participant.id)) return;
    watchedParticipants.add(participant.id);
    participant
      .on('videoUpdate', () => syncParticipantVideo(participant))
      .on('audioUpdate', () => {
        syncParticipantVideo(participant);
        syncRemoteAudio(participant);
      })
      .on('screenShareUpdate', () => {
        syncScreenShare(participant);
        syncRemoteAudio(participant);
      });
  }

  function syncJoinedParticipants() {
    if (!meeting) return;
    const activeKeys = new Set();
    for (const participant of meeting.participants.joined.toArray()) {
      const key = `${participant.id}:camera`;
      activeKeys.add(key);
      watchParticipant(participant);
      syncParticipantVideo(participant);
      syncRemoteAudio(participant);
      syncScreenShare(participant);
    }
    for (const [key, entry] of videoTiles) {
      if (!entry.local && !entry.screenShare && !activeKeys.has(key)) {
        watchedParticipants.delete(entry.participant.id);
        removeTile(key);
      }
    }
    if (!isHost && localTile) videoGrid.append(localTile);
  }

  function syncScreenShare(participant, local = false) {
    if (!participant.screenShareEnabled) {
      removeTile(`${local ? 'self' : participant.id}:screen`);
      return;
    }
    const entry = makeTile(participant, local, true);
    if (!entry.registered) {
      participant.registerScreenshareVideoElement(entry.video);
      entry.registered = true;
    }
    setPlaceholder(entry.tile, false);
  }

  function removeRemoteAudio(key) {
    const element = remoteAudio.get(key);
    if (!element) return;
    element.pause();
    element.srcObject = null;
    element.remove();
    remoteAudio.delete(key);
  }

  function attachRemoteAudio(key, participant, track) {
    if (!track) {
      removeRemoteAudio(key);
      return;
    }
    const current = remoteAudio.get(key);
    if (current?.dataset.trackId === track.id) return;
    removeRemoteAudio(key);
    const audio = document.createElement('audio');
    audio.className = 'learning-live-remote-audio';
    audio.autoplay = true;
    audio.setAttribute('aria-label', `Audio from ${participant.name || 'a participant'}`);
    audio.dataset.trackId = track.id;
    audio.srcObject = new MediaStream([track]);
    root.append(audio);
    remoteAudio.set(key, audio);
    audio.play().catch((error) => {
      console.warn('Browser did not start live classroom audio automatically:', error);
      showAudioPlaybackHelp();
    });
  }

  function syncRemoteAudio(participant) {
    const participantKey = participant.id;
    attachRemoteAudio(
      `${participantKey}:audio`,
      participant,
      participant.audioEnabled ? participant.audioTrack : null
    );
    attachRemoteAudio(
      `${participantKey}:screen-audio`,
      participant,
      participant.screenShareEnabled ? participant.screenShareTracks?.audio : null
    );
  }

  function removeRemoteParticipant(participant) {
    removeTile(`${participant.id}:camera`);
    removeTile(`${participant.id}:screen`);
    for (const key of remoteAudio.keys()) {
      if (key.startsWith(`${participant.id}:`)) removeRemoteAudio(key);
    }
  }

  function updateMediaButtons() {
    if (microphoneButton) {
      const enabled = Boolean(meeting?.self.audioEnabled);
      microphoneButton.textContent = enabled ? '🎙 Mute mic' : '🎙 Turn mic on';
      microphoneButton.setAttribute('aria-pressed', String(enabled));
      if (localAudioStatus) localAudioStatus.textContent = enabled ? '🎙 Mic on' : '🔇 Mic off';
    }
    if (cameraButton) {
      const enabled = Boolean(meeting?.self.videoEnabled);
      cameraButton.textContent = enabled ? '📷 Turn camera off' : '📷 Turn camera on';
      cameraButton.setAttribute('aria-pressed', String(enabled));
      setPlaceholder(localTile, !enabled);
    }
    if (screenButton) {
      screenSharing = Boolean(meeting?.self.screenShareEnabled);
      screenButton.textContent = screenSharing ? '🖥 Stop sharing' : '🖥 Share screen';
      screenButton.setAttribute('aria-pressed', String(screenSharing));
    }
    if (handButton) {
      handButton.textContent = handRaised ? '✋ Lower hand' : '✋ Raise hand';
      handButton.setAttribute('aria-pressed', String(handRaised));
    }
  }

  function setControlsEnabled(enabled) {
    for (const button of [microphoneButton, cameraButton, screenButton, handButton, leaveButton]) {
      if (button) button.disabled = !enabled;
    }
    if (joinButton) {
      joinButton.disabled = false;
      joinButton.hidden = enabled;
      joinButton.textContent = 'Join lesson';
    }
    const controls = root.querySelector('[data-live-controls]');
    if (controls) controls.classList.toggle('is-joined', enabled);
  }

  function registerMeetingEvents(activeMeeting) {
    activeMeeting.participants.joined
      .on('participantJoined', (participant) => {
        watchParticipant(participant);
        syncParticipantVideo(participant);
        syncRemoteAudio(participant);
        syncScreenShare(participant);
        updateParticipantCount();
      })
      .on('participantLeft', (participant) => {
        removeRemoteParticipant(participant);
        watchedParticipants.delete(participant.id);
        raisedHands.delete(participant.id);
        renderRaisedHands();
        updateParticipantCount();
      });
    activeMeeting.participants.audioSubscribed
      .on('participantJoined', syncRemoteAudio)
      .on('participantLeft', (participant) => {
        removeRemoteAudio(`${participant.id}:audio`);
      });
    activeMeeting.participants.on('broadcastedMessage', ({ type, payload, peerId }) => {
      if (type !== 'HAND_RAISE' || peerId === activeMeeting.self.peerId) return;
      if (payload?.raised === true) raisedHands.set(peerId, String(payload.name || 'A learner'));
      else raisedHands.delete(peerId);
      renderRaisedHands();
    });
    activeMeeting.self
      .on('audioUpdate', updateMediaButtons)
      .on('videoUpdate', updateMediaButtons)
      .on('screenShareUpdate', () => {
        syncScreenShare(activeMeeting.self, true);
        updateMediaButtons();
      });
    activeMeeting.self.on('roomLeft', ({ state }) => {
      if (meeting !== activeMeeting || leaving || ending) return;
      clearMediaElements(activeMeeting);
      watchedParticipants.clear();
      raisedHands.clear();
      handRaised = false;
      renderRaisedHands();
      meeting = null;
      setControlsEnabled(false);
      updateMediaButtons();
      updateParticipantCount();
      if (state === 'ended') {
        setConnectionStatus('Lesson ended', 'ended');
        setFeedback('The teacher has ended this lesson.');
        if (joinButton) {
          joinButton.disabled = true;
          joinButton.textContent = 'Lesson ended';
        }
      } else {
        setConnectionStatus('Disconnected');
        setFeedback('You have been disconnected. You can try joining again while the lesson is live.');
        if (joinButton) joinButton.textContent = 'Try joining again';
        showError('Your connection to the live lesson ended.');
      }
    });
  }

  function registerLocalVideo(activeMeeting) {
    localVideo = createVideoElement('Your camera');
    localVideo.muted = true;
    localMedia.append(localVideo);
    activeMeeting.self.registerVideoElement(localVideo);
  }

  function clearMediaElements(activeMeeting) {
    if (localVideo) {
      activeMeeting.self.deregisterVideoElement(localVideo);
      localVideo.remove();
      localVideo = null;
    }
    for (const key of videoTiles.keys()) removeTile(key);
    for (const key of remoteAudio.keys()) removeRemoteAudio(key);
    audioPlaybackBlocked = false;
    if (audioUnlockButton) {
      audioUnlockButton.hidden = true;
      audioUnlockButton.disabled = false;
    }
    setPlaceholder(localTile, true);
  }

  async function getToken() {
    const response = await fetch(root.dataset.tokenUrl, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' }
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Could not join this live lesson.');
    if (!result.token) throw new Error('The live classroom returned an invalid participant token.');
    return result.token;
  }

  async function joinLesson() {
    clearError();
    joinButton.disabled = true;
    joinButton.textContent = 'Connecting…';
    setConnectionStatus('Connecting…', 'connecting');
    setFeedback('Connecting to the live lesson…');

    try {
      const token = await getToken();
      const activeMeeting = await RealtimeKitClient.init({
        authToken: token,
        defaults: { audio: false, video: false, viewMode: 'ACTIVE_GRID' },
        onError: (error) => console.error('RealtimeKit reported a classroom error:', error)
      });
      meeting = activeMeeting;
      registerMeetingEvents(activeMeeting);
      await activeMeeting.join();
      registerLocalVideo(activeMeeting);
      setControlsEnabled(true);
      setConnectionStatus('Connected', 'connected');
      syncJoinedParticipants();
      updateParticipantCount();

      const mediaResults = await Promise.allSettled([
        isHost ? activeMeeting.self.enableAudio() : Promise.resolve(),
        isHost ? activeMeeting.self.enableVideo() : Promise.resolve()
      ]);
      const failedMedia = mediaResults.some((result) => result.status === 'rejected');
      if (failedMedia) {
        setFeedback('You are connected. One or more devices could not start; check browser permissions and use the controls to retry.');
        for (const result of mediaResults) {
          if (result.status === 'rejected') console.warn('Live classroom media device could not start:', result.reason);
        }
      } else if (!audioPlaybackBlocked) {
        setFeedback(isHost
          ? 'You are live. Learners in this class can join while the lesson is open.'
          : 'You are listening. Your microphone and camera stay off until you turn them on.');
      }
      updateMediaButtons();
    } catch (error) {
      console.error('Live classroom connection failed:', error);
      const failedMeeting = meeting;
      meeting = null;
      if (failedMeeting) {
        clearMediaElements(failedMeeting);
        try {
          await failedMeeting.leave();
        } catch (cleanupError) {
          console.error('Could not clean up the failed RealtimeKit connection:', cleanupError);
        }
      }
      updateMediaButtons();
      setConnectionStatus('Could not connect');
      joinButton.disabled = false;
      joinButton.textContent = 'Try joining again';
      setFeedback('Check your connection and try again.');
      showError(error.message || 'Could not connect to the live classroom.');
    }
  }

  async function runControl(action, fallbackMessage) {
    if (!meeting) return;
    clearError();
    try {
      await action();
      updateMediaButtons();
    } catch (error) {
      console.error(fallbackMessage, error);
      showError(error.message || fallbackMessage);
    }
  }

  async function leaveLesson() {
    if (!meeting) return;
    clearError();
    const activeMeeting = meeting;
    leaving = true;
    try {
      if (handRaised) {
        try {
          await activeMeeting.participants.broadcastMessage('HAND_RAISE', {
            raised: false,
            name: root.dataset.userName || 'A learner'
          });
        } catch (error) {
          console.warn('Could not lower the raised hand before leaving:', error);
        }
      }
      await activeMeeting.leave();
      meeting = null;
      clearMediaElements(activeMeeting);
      watchedParticipants.clear();
      raisedHands.clear();
      handRaised = false;
      screenSharing = false;
      renderRaisedHands();
      setControlsEnabled(false);
      updateMediaButtons();
      setConnectionStatus('Left lesson');
      setFeedback('You left the lesson. You can rejoin while it is still live.');
      updateParticipantCount();
    } catch (error) {
      console.error('Could not leave live lesson:', error);
      showError(error.message || 'Could not leave the live lesson.');
    } finally {
      leaving = false;
    }
  }

  async function enableLessonSound() {
    if (!meeting || !audioUnlockButton) return;
    audioUnlockButton.disabled = true;
    try {
      const audioElements = [...remoteAudio.values()];
      if (audioElements.length === 0) {
        setFeedback('No lesson audio is available yet. Sound will play when your teacher or a classmate speaks.');
        return;
      }
      await Promise.all(audioElements.map((audio) => audio.play()));
      audioPlaybackBlocked = false;
      audioUnlockButton.hidden = true;
      setFeedback('Lesson sound is on. You can hear your teacher and classmates.');
    } catch (error) {
      console.error('Could not enable live classroom sound:', error);
      showAudioPlaybackHelp();
      showError('Sound is still blocked. Check your device volume and browser audio permissions, then try again.');
    } finally {
      audioUnlockButton.disabled = false;
    }
  }

  async function toggleHand() {
    if (!meeting || !handButton) return;
    const nextState = !handRaised;
    await meeting.participants.broadcastMessage('HAND_RAISE', {
      raised: nextState,
      name: root.dataset.userName || 'A learner'
    });
    handRaised = nextState;
    updateMediaButtons();
    renderRaisedHands();
    setFeedback(handRaised ? 'Your hand is raised. The teacher can see your request.' : 'Your hand is lowered.');
  }

  async function endLesson() {
    if (ending) return;
    ending = true;
    clearError();
    if (endConfirmButton) endConfirmButton.disabled = true;
    try {
      const csrfToken = endForm.querySelector('input[name="_csrf"]')?.value;
      const response = await fetch(root.dataset.endUrl, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {})
        },
        body: JSON.stringify({})
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Could not end the live lesson.');
      const activeMeeting = meeting;
      meeting = null;
      if (activeMeeting) {
        try {
          await activeMeeting.leave();
        } catch (cleanupError) {
          console.warn('RealtimeKit connection closed after ending the lesson:', cleanupError);
        }
      }
      window.location.assign(root.dataset.returnUrl);
    } catch (error) {
      ending = false;
      if (endConfirmButton) endConfirmButton.disabled = false;
      console.error('Could not end live lesson:', error);
      showError(error.message || 'Could not end the live lesson.');
      if (endDialog?.isConnected && !endDialog.open) endDialog.showModal();
    }
  }

  joinButton?.addEventListener('click', joinLesson);
  microphoneButton?.addEventListener('click', () => runControl(
    () => meeting.self.audioEnabled ? meeting.self.disableAudio() : meeting.self.enableAudio(),
    'Could not change your microphone setting.'
  ));
  cameraButton?.addEventListener('click', () => runControl(
    () => meeting.self.videoEnabled ? meeting.self.disableVideo() : meeting.self.enableVideo(),
    'Could not change your camera setting.'
  ));
  screenButton?.addEventListener('click', () => runControl(async () => {
    if (meeting.self.screenShareEnabled) await meeting.self.disableScreenShare();
    else await meeting.self.enableScreenShare();
    syncScreenShare(meeting.self, true);
  }, 'Could not change screen sharing.'));
  handButton?.addEventListener('click', () => runControl(toggleHand, 'Could not update your raised hand.'));
  audioUnlockButton?.addEventListener('click', enableLessonSound);
  leaveButton?.addEventListener('click', leaveLesson);
  endForm?.addEventListener('submit', (event) => {
    if (!endDialog) return;
    event.preventDefault();
    clearError();
    endDialog.showModal();
  });
  endCancelButton?.addEventListener('click', () => endDialog.close('cancel'));
  endConfirmButton?.addEventListener('click', () => {
    endDialog.close('confirm');
    endLesson();
  });

  updateParticipantCount();
  updateMediaButtons();
}
