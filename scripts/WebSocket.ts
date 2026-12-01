enum CONNECTION_STATE_ENUM {
	DISCONNECTED,
	CONNECTING,
	CONNECTED,
}

const s_params = new URLSearchParams(window.location.search);
const device = parseInt(s_params.get("device") ?? "1") ?? 1;
console.log("DEVICE", device);

let state = CONNECTION_STATE_ENUM.CONNECTING;
const ws = new WebSocket("ws://172.26.240." + device + ":5000");
//const ws = new WebSocket("ws:/localhost:5000");
(globalThis as any).ws = ws;
(globalThis as any).WAIT_FOR_AFTER_RESET = false;
console.log("SCRIPT");

const connectionLabel = document.getElementById(
	"connectionLabel",
) as HTMLElement;

ws.onopen = () => {
	state = CONNECTION_STATE_ENUM.CONNECTED;
	console.log("WebSocket opened!");
	connectionLabel.textContent = "Verbunden 🟢";
};

let lastT = performance.now();

ws.onmessage = async (e) => {
	const json = JSON.parse(e.data);
	//console.log("Recieved message:", e, json);

	if (json == undefined || json.id == undefined) return;

	if (json.id == "after_reset") {
		(globalThis as any).WAIT_FOR_AFTER_RESET = false;
		return;
	}

	if ((globalThis as any).WAIT_FOR_AFTER_RESET === true) {
		console.warn("DROPPED MESSAGE BECAUSE OF WAIT_FOR_AFTER_RESET", json);
		return;
	}

	if (json.id === "points") {
		//console.log(json.data.points);
		for (const point of json.data) {
			(globalThis as any).MAP_POINTS.push({
				...point,
				angle: radientToDegree(point.angle),
			});
		}
		render();
	} else if (json.id === "car") {
		let nowT = performance.now();
		//console.log("deltaT", nowT - lastT);
		lastT = nowT;

		//console.log("CAR", json.data);
		//console.log(json.data.x, json.data.y);
		setPublicRoboPosition(
			json.data.x,
			json.data.y,
			radientToDegree(json.data.angle),
		);

		//drawEverything();
	} else if (json.id === "room_lines") {
		for (const line of json.data) {
			(globalThis as any).ROOM_LINES.push(line);
		}
		render();
	} else if (json.id === "expected_lines") {
		while (EXPECTED_LINES.length > 0) {
			EXPECTED_LINES.pop();
		}
		for (const line of json.data) {
			(globalThis as any).EXPECTED_LINES.push(line);
		}
		render();
	} else if (json.id === "target_reached") {
	} else {
		console.error("Message ID is unknown", json.id);
	}
};

ws.onclose = () => {
	state = CONNECTION_STATE_ENUM.DISCONNECTED;
	connectionLabel.textContent = "Verbindungsfehler 🔴";
};

ws.onerror = (e) => {
	console.error(e);
};
