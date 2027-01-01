import {
  FetchCommentsRequest,
  FetchCommentsResponse,
  GetSettingsResponse,
  Message,
  SetSettingsRequest,
} from "../messaging";
import { SizeLevel, OpacityLevel, Settings, SpeedLevel } from "../settings";
import { TimePartitionedLookup } from "../timePartitionedLookup";
import { getIsVideoUrl, getVideoId, parseVideoTimestamps } from "../youtube";

interface CommentView {
  text: string;
  time: number;
  displayEntropy: number;
  lane: number;
}

(async () => {
  const COMMENT_TEXT_MAX_LENGTH = 200;
  const CANVAS_ID = "niconico-yt-canvas";
  const MAX_NUM_FETCHES = 10;
  const CANVAS_SCALE = 1;
  const NUM_LANES = 20;
  const LANE_INTERVAL_SEC = 10;
  const Y_JITTER_RANGE = 10;

  let numFetchesLeft = MAX_NUM_FETCHES;
  let videoStream: any;
  let player: Element;
  let container: Element;
  let canvas: HTMLCanvasElement;
  let ctx: CanvasRenderingContext2D;

  let settings: Settings;

  let videoId: string;
  let pageToken: string | undefined;
  let currentRawUrl = window.location.href;

  const commentsLookup = new TimePartitionedLookup<CommentView>(1, 20);
  const availableLanesLookup = new Map<number, Array<number>>();

  async function updateComments() {
    if (!videoId || !canvas) {
      return;
    }

    if (numFetchesLeft <= 0) {
      return;
    }

    numFetchesLeft--;

    const req: FetchCommentsRequest = {
      id: Message.FETCH_COMMENTS,
      args: { videoId, pageToken },
    };
    const res: FetchCommentsResponse = await new Promise((resolve) => {
      chrome.runtime.sendMessage(req, (res) => {
        resolve(res);
      });
    });

    if (res.status !== 200) {
      numFetchesLeft = 0;
      return;
    }

    pageToken = res.nextPageToken;

    // Process and insert comments into lookup
    for (const commentText of res.commentTexts) {
      if (commentText.length <= COMMENT_TEXT_MAX_LENGTH) {
        const videoTimestamps = parseVideoTimestamps(commentText);
        for (const videoTimestamp of videoTimestamps) {
          // Find available lane
          const lanesLookupIdx =
            Math.floor(videoTimestamp / LANE_INTERVAL_SEC) * LANE_INTERVAL_SEC;
          if (!availableLanesLookup.has(lanesLookupIdx)) {
            const lanes = Array.from({ length: NUM_LANES }, (_, i) => i);
            availableLanesLookup.set(lanesLookupIdx, lanes);
          }
          const availableLanes = availableLanesLookup.get(lanesLookupIdx)!;
          // Choose from available lanes randomly. Fallback to any random lane if
          // no available lanes left.
          let lane = Math.floor(Math.random() * NUM_LANES);
          if (availableLanes.length > 0) {
            const laneIdx = Math.floor(Math.random() * availableLanes.length);
            lane = availableLanes.splice(laneIdx, 1)[0];
          }

          // Generate entropy value
          const displayEntropy = Math.random();

          // Create and insert comment into lookup
          const comment: CommentView = {
            text: commentText,
            time: videoTimestamp,
            displayEntropy,
            lane,
          };
          commentsLookup.put(videoTimestamp, comment);
        }
      }
    }

    // Stop fetching if no more pages
    if (pageToken === undefined) {
      numFetchesLeft = 0;
      return;
    }
  }

  function initDom() {
    if (!player || !videoStream) {
      console.log("Missing player or video stream.");
      return;
    }

    container = player.getElementsByClassName("html5-video-container")[0];

    // Add canvas to video player
    canvas = document.getElementById(CANVAS_ID) as HTMLCanvasElement;
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.id = CANVAS_ID;
      canvas.style.width = `${player.clientWidth}px`;
      canvas.style.height = `${player.clientHeight}px`;
      canvas.style.position = "absolute";
      canvas.style.pointerEvents = "none";
      canvas.width = player.clientWidth * CANVAS_SCALE;
      canvas.height = player.clientHeight * CANVAS_SCALE;

      container.appendChild(canvas);

      const candidateCtx = canvas.getContext("2d");
      if (!candidateCtx) {
        return;
      }
      ctx = candidateCtx;

      // Resize canvas
      const resizeObserver = new ResizeObserver((entries) => {
        ctx.canvas.style.width = `${player.clientWidth}px`;
        ctx.canvas.style.height = `${player.clientHeight}px`;
        ctx.canvas.width = player.clientWidth * CANVAS_SCALE;
        ctx.canvas.height = player.clientHeight * CANVAS_SCALE;
        ctx.fillStyle = "white";
        ctx.lineWidth = 3;
        ctx.lineCap = "round";
        ctx.font = "30px Arial";
      });
      resizeObserver.observe(player);
    }
  }

  function initVideo() {
    const url = new URL(window.location.href);
    if (!getIsVideoUrl(url)) {
      return;
    }

    const candidateVideoId = getVideoId(url);
    if (!candidateVideoId) {
      return;
    }
    videoId = candidateVideoId;

    numFetchesLeft = MAX_NUM_FETCHES;
    pageToken = undefined;
    commentsLookup.clear();
    updateComments();
    console.log("Video initialized!");
  }

  // Init dom elements when video url and video stream and player elements are loaded.
  // This should only happen once.
  const initDomObserver = new MutationObserver(() => {
    const url = new URL(window.location.href);
    if (!getIsVideoUrl(url)) {
      return;
    }

    videoStream = document.getElementsByClassName("video-stream")[0];
    if (!videoStream) {
      return;
    }

    const candidatePlayer = document.getElementById("movie_player");
    if (!candidatePlayer) {
      return;
    }
    player = candidatePlayer;

    initDom();
    initDomObserver.disconnect();
    console.log("DOM initialized!");
  });
  initDomObserver.observe(document.body, { subtree: true, childList: true });

  // Re-init video when url location changes
  new MutationObserver(() => {
    const rawUrl = window.location.href;
    if (rawUrl !== currentRawUrl) {
      initVideo();
      currentRawUrl = window.location.href;
    }
  }).observe(document, { subtree: true, childList: true });

  let lastVideoTime = 0;
  let lastAnimTime = 0;
  let lastTime = 0;

  const draw = (now: DOMHighResTimeStamp) => {
    requestAnimationFrame(draw);

    if (!videoStream || !canvas || !ctx) {
      return;
    }

    if (!settings) {
      return;
    }

    // Smooth comment scrolling by linearly predicting next video time
    // using animation time when video time does not update.
    const currentVideoTime = videoStream.currentTime;
    const videoTimeDiff = currentVideoTime - lastVideoTime;
    const animTimeDiff = (now - lastAnimTime) / 1000;

    const currentTime =
      videoTimeDiff <= 0.0001 && !videoStream.paused
        ? lastTime + animTimeDiff
        : currentVideoTime;

    lastVideoTime = currentVideoTime;
    lastAnimTime = now;
    lastTime = currentTime;

    switch (settings.commentOpacity) {
      case OpacityLevel.HIGH:
        ctx.globalAlpha = 1;
        break;
      case OpacityLevel.MEDIUM:
        ctx.globalAlpha = 0.6;
        break;
      case OpacityLevel.LOW:
        ctx.globalAlpha = 0.3;
        break;
    }

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (!settings.commentsVisible) {
      return;
    }

    const timedComments = commentsLookup.get(currentTime);
    for (const comment of timedComments) {
      let speedMultiplier = 2;
      switch (settings.commentSpeed) {
        case SpeedLevel.HIGH:
          speedMultiplier = 4;
          break;
        case SpeedLevel.MEDIUM:
          speedMultiplier = 2;
          break;
        case SpeedLevel.LOW:
          speedMultiplier = 1;
          break;
      }

      let fontSizeMultiplier = 3;
      switch (settings.commentSize) {
        case SizeLevel.LARGE:
          fontSizeMultiplier = 4;
          break;
        case SizeLevel.MEDIUM:
          fontSizeMultiplier = 3;
          break;
        case SizeLevel.SMALL:
          fontSizeMultiplier = 2;
          break;
      }

      const fontSize = Math.floor(canvas.clientWidth / 80) * fontSizeMultiplier;
      const lineWidth = Math.floor(fontSize / 10);

      ctx.font = `${fontSize}px Arial`;
      ctx.lineWidth = lineWidth;

      const speed = (canvas.clientWidth / 8) * speedMultiplier;
      const x = canvas.clientWidth / 2 + speed * (comment.time - currentTime);
      const yJitter =
        Y_JITTER_RANGE * comment.displayEntropy - Y_JITTER_RANGE / 2;
      const y =
        (canvas.height - fontSize) * (comment.lane / NUM_LANES) +
        fontSize +
        yJitter;

      if (x + comment.text.length * fontSize > -20 || x < canvas.width + 20) {
        ctx.strokeText(comment.text, x, y);
        ctx.fillText(comment.text, x, y);
      }
    }
  };

  chrome.runtime.onMessage.addListener((message) => {
    if (message.id === Message.SET_SETTINGS) {
      const req = message as SetSettingsRequest;
      settings = req.args.settings;
    }
  });

  // Fetch settings with retry
  for (let i = 0; i < 5; i++) {
    const res: GetSettingsResponse = await new Promise((resolve) => {
      chrome.runtime.sendMessage(
        {
          id: Message.GET_SETTINGS,
        },
        (res) => {
          resolve(res);
        }
      );
    });
    if (res) {
      settings = res.settings;
      break;
    } else {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }

  initVideo();
  setInterval(updateComments, 2_000);
  requestAnimationFrame(draw);
})();
