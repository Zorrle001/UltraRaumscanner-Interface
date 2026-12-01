import type { ServerWebSocket } from "bun";

const FPS = 2;
const INTERVAL = 1000 / FPS;

const server = Bun.serve({
	hostname: "0.0.0.0",
	port: 5000,

	fetch(req, server) {
		if (server.upgrade(req)) return;
		return new Response("Car-WebSocket läuft");
	},

	websocket: {
		open(ws) {
			roboPosition.x = 0;
			roboPosition.y = 0;
			roboPosition.angle = 0;

			ws.send(
				JSON.stringify({
					id: "room_lines",
					data: ROOM_LINES,
				}),
			);

			ws.send(
				JSON.stringify({
					id: "car",
					data: {
						x: roboPosition.x,
						y: roboPosition.y,
						angle: roboPosition.angle * DEG_TO_RAD,
					},
				}),
			);

			startExploration(ws);
		},
		message() {},
		close() {
			stopExploration?.();
		},
	},
});

console.log("WebSocket: ws://192.168.137.51:5000");

// ---

type Line = {
	x1: number;
	y1: number;
	x2: number;
	y2: number;
};

type RoboPosition = {
	x: number;
	y: number;
	angle: number;
};

type Point = {
	op?: "add" | "remove";
	x: number;
	y: number;
	sensorAngle: number;
	sensorIndex: number;
	distance: number;
	angle: number;
	timestamp: number;
};

const roboPosition: RoboPosition = {
	x: 0,
	y: 0,
	angle: 0,
};

const ROOM_LINES: Line[] = [
	// Rechteck
	{
		x1: -250,
		y1: 100,
		x2: 450,
		y2: 150,
	},
	{
		x1: 450,
		y1: 150,
		x2: 250,
		y2: -100,
	},
	{
		x1: 250,
		y1: -100,
		x2: -250,
		y2: -100,
	},
	{
		x1: -250,
		y1: -100,
		x2: -250,
		y2: 100,
	},
	{ x1: 30 * 2, y1: 60 * 2 - 60, x2: 60 * 2, y2: 60 * 2 - 60 },
	{ x1: 60 * 2, y1: 60 * 2 - 60, x2: 60 * 2, y2: 30 * 2 - 60 },
	{ x1: 60 * 2, y1: 30 * 2 - 60, x2: 30 * 2, y2: 30 * 2 - 60 },
	{ x1: 30 * 2, y1: 30 * 2 - 60, x2: 30 * 2, y2: 60 * 2 - 60 },
];

const SENSOR_ANGLES = [0, 60, 120, 180, 240, 300];
const MAX_DISTANCE = 5000;
const DEG_TO_RAD = Math.PI / 180;
const CONE_SLOPE = Math.tan(15 * DEG_TO_RAD);
const EPSILON = 1e-9;

const SCANNED_DISTANCES: Point[] = [];
const EXPECTED_LINES: Line[] = [];

function getRoboDistance(
	roboPosition: RoboPosition,
	sensorAngle: number,
	walls: readonly Line[] = ROOM_LINES,
): number {
	/*const angle = (90 - roboPosition.angle - sensorAngle) * DEG_TO_RAD;
	const cos = Math.cos(angle);
	const sin = Math.sin(angle);*/
	const heading = (roboPosition.angle + sensorAngle) * DEG_TO_RAD;
	const cos = Math.sin(heading); // X-Anteil der Sensorachse
	const sin = Math.cos(heading); // Y-Anteil der Sensorachse (+Y nach oben)

	let nearest = Infinity;

	wallLoop: for (const wall of walls) {
		// Wandendpunkte relativ zum Roboter.
		const ax = wall.x1 - roboPosition.x;
		const ay = wall.y1 - roboPosition.y;
		const bx = wall.x2 - roboPosition.x;
		const by = wall.y2 - roboPosition.y;

		// Koordinaten entlang und quer zur Sensorachse.
		const aForward = ax * cos + ay * sin;
		const bForward = bx * cos + by * sin;
		const aSide = -ax * sin + ay * cos;
		const bSide = -bx * sin + by * cos;

		// t = 0 ist der erste Wandendpunkt, t = 1 der zweite.
		let tMin = 0;
		let tMax = 1;

		// Die Wand an beiden Rändern des Messkegels abschneiden.
		for (const side of [-1, 1]) {
			const a = aForward * CONE_SLOPE + side * aSide;
			const b = bForward * CONE_SLOPE + side * bSide;
			const f0 = Math.abs(a) <= EPSILON ? 0 : a;
			const f1 = Math.abs(b) <= EPSILON ? 0 : b;

			if (f0 < 0 && f1 < 0) {
				continue wallLoop;
			}

			if (f0 < 0) {
				tMin = Math.max(tMin, f0 / (f0 - f1));
			} else if (f1 < 0) {
				tMax = Math.min(tMax, f0 / (f0 - f1));
			}
		}

		if (tMin > tMax) {
			continue;
		}

		// Den Roboter auf die Wand projizieren und die Projektion
		// auf das sichtbare Teilstück begrenzen.
		const dx = bx - ax;
		const dy = by - ay;
		const lengthSquared = dx * dx + dy * dy;
		const projection =
			lengthSquared === 0 ? 0 : -(ax * dx + ay * dy) / lengthSquared;
		const t = Math.max(tMin, Math.min(tMax, projection));

		nearest = Math.min(nearest, Math.hypot(ax + t * dx, ay + t * dy));
	}

	return nearest <= MAX_DISTANCE ? nearest : -1;
}

function getRoboDistances(pose: RoboPosition = roboPosition): Point[] {
	const timestamp = Date.now();

	return SENSOR_ANGLES.map((sensorAngle, sensorIndex) => ({
		x: pose.x,
		y: pose.y,
		sensorAngle,
		sensorIndex,
		distance: getRoboDistance(pose, sensorAngle),
		angle: pose.angle + sensorAngle,
		timestamp,
	}));
}

function driveForwards(distance: number): void {
	const angle = roboPosition.angle * DEG_TO_RAD;

	roboPosition.x += Math.sin(angle) * distance;
	roboPosition.y += Math.cos(angle) * distance;
}

let stopExploration: (() => void) | undefined;

function startExploration(ws: ServerWebSocket): void {
	stopExploration?.();

	SCANNED_DISTANCES.length = 0;
	EXPECTED_LINES.length = 0;

	const step = createExplorer();
	let newPositions = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;

	stopExploration = () => clearTimeout(timer);

	function tick(): void {
		const { points, done } = step();

		if (points.length > 0) {
			SCANNED_DISTANCES.push(...points);
			newPositions++;

			let radientPoints = points.map((point) => ({
				...point,
				angle: degreeToRadient(point.angle),
			}));

			ws.send(JSON.stringify({ id: "points", data: radientPoints }));
		}

		if (newPositions >= 12 || (done && newPositions > 0)) {
			rebuildExpectedLines();
			ws.send(
				JSON.stringify({ id: "expected_lines", data: EXPECTED_LINES }),
			);
			newPositions = 0;
		}

		ws.send(
			JSON.stringify({
				id: "car",
				data: {
					x: roboPosition.x,
					y: roboPosition.y,
					angle: roboPosition.angle * DEG_TO_RAD,
				},
			}),
		);

		if (!done) timer = setTimeout(tick, INTERVAL);
	}

	timer = setTimeout(tick, INTERVAL);
}

console.log(getRoboDistances());

console.log(getRoboDistance({ x: 50, y: 25, angle: 0 }, 0)); // 75
console.log(getRoboDistance({ x: 50, y: 25, angle: 90 }, 0)); // 200
console.log(getRoboDistance({ x: 50, y: 25, angle: 180 }, 0)); // 125
console.log(getRoboDistance({ x: 50, y: 25, angle: 270 }, 0)); // 300

// EXPECTED LINE CALCULATIONS
const MAP_HALF_BEAM = 15 * DEG_TO_RAD;
const MAP_BEAM_COS = Math.cos(MAP_HALF_BEAM);
const MAP_BEAM_SIN = Math.sin(MAP_HALF_BEAM);

const MAP_MIN_POSITIONS = 5;
const MAP_MIN_LENGTH = 40;
const MAP_MIN_WEIGHT = 2.5;
const MAP_MAX_RMS = 2.5;
const MAP_MAX_GAP = 75;
const MAP_OFFSET_STEP = 4;
const MAP_MAX_LINES = 12;

type MapScan = RoboPosition & {
	distance: number;
	ux: number;
	uy: number;
	weight: number;
	origin: string;
};

type WallVote = {
	scan: MapScan;
	offset: number;
	along: number;
};

type WallFit = {
	line: Line;
	normalDeg: number;
	score: number;
	votes: WallVote[];
};

function collectMapScans(points: readonly Point[]): MapScan[] {
	const unique = new Map<string, MapScan>();

	for (const p of points) {
		// -1: kein Echo. 0: Kontakt im Ursprung, ohne Richtungsinformation.
		if (!(p.distance > 0 && p.distance <= MAX_DISTANCE)) continue;

		// p.angle ist bereits der absolute Sensorwinkel in Grad.
		const angle = ((p.angle % 360) + 360) % 360;
		const heading = angle * DEG_TO_RAD;
		const origin = `${Math.round(p.x / 5)},${Math.round(p.y / 5)}`;
		const key = `${origin}:${Math.round(angle * 10) % 3600}`;

		unique.set(key, {
			x: p.x,
			y: p.y,
			angle,
			distance: p.distance,
			ux: Math.sin(heading),
			uy: Math.cos(heading),
			weight: 1 / (1 + (p.distance / 150) ** 2),
			origin,
		});
	}

	return [...unique.values()];
}

const MAP_ECHO_TOLERANCE = 1.0;
const MAP_ECHO_SCORE_SCALE = 0.35;

function mapEchoError(scan: MapScan, walls: readonly Line[]): number {
	// scan.angle enthält bereits den absoluten Sensorwinkel in Grad.
	const predicted = getRoboDistance(scan, 0, walls);

	return predicted < 0 ? Infinity : Math.abs(predicted - scan.distance);
}

type MapFitLimits = {
	minPositions: number;
	minLength: number;
	minScore: number;
	maxGap: number;
	strictFreeSpace: boolean;
};

function overlapsAcceptedWall(
	candidate: Line,
	accepted: readonly Line[],
): boolean {
	const dx = candidate.x2 - candidate.x1;
	const dy = candidate.y2 - candidate.y1;
	const length = Math.hypot(dx, dy);
	if (length === 0) return false;

	const maxAngleDifference = Math.sin(6 * DEG_TO_RAD);
	const maxSeparation = 3;
	const minOverlap = 0.65;

	for (const wall of accepted) {
		const wx = wall.x2 - wall.x1;
		const wy = wall.y2 - wall.y1;
		const wallLength = Math.hypot(wx, wy);
		if (wallLength === 0) continue;

		const ux = wx / wallLength;
		const uy = wy / wallLength;

		// Unterschied der Ausrichtungen, unabhängig von der Endpunktreihenfolge.
		if (Math.abs((ux * dy - uy * dx) / length) > maxAngleDifference) {
			continue;
		}

		const ax = candidate.x1 - wall.x1;
		const ay = candidate.y1 - wall.y1;
		const bx = candidate.x2 - wall.x1;
		const by = candidate.y2 - wall.y1;

		const a = ax * ux + ay * uy;
		const b = bx * ux + by * uy;
		const lo = Math.max(0, Math.min(a, b));
		const hi = Math.min(wallLength, Math.max(a, b));
		const shorterLength = Math.min(wallLength, Math.abs(b - a));

		if (hi - lo < minOverlap * shorterLength) continue;

		// Abstand an beiden Enden der Überlappung prüfen. Eine Linie,
		// die die andere nur kreuzt, ist dadurch nicht gleich ein Duplikat.
		const aSide = -ax * uy + ay * ux;
		const bSide = -bx * uy + by * ux;
		const sideAt = (s: number) =>
			aSide + ((s - a) / (b - a)) * (bSide - aSide);

		if (
			Math.max(Math.abs(sideAt(lo)), Math.abs(sideAt(hi))) <=
			maxSeparation
		) {
			return true;
		}
	}

	return false;
}

function respectsFreeSpace(
	line: Line,
	scans: readonly MapScan[],
	support: number,
	strict: boolean,
): boolean {
	const walls = [line];
	const maxConflict = Math.max(1, support * 0.2);
	const conflictingOrigins = new Set<string>();
	let conflict = 0;

	for (const scan of scans) {
		const predicted = getRoboDistance(scan, 0, walls);
		if (predicted < 0) continue;

		const earlyBy = scan.distance - predicted;

		// Für kurze Kanten verlangen wir weniger Treffer, prüfen dafür
		// strenger, ob die Kante in bereits gemessenen Freiraum ragt.
		if (strict && earlyBy > 2) {
			conflictingOrigins.add(scan.origin);
			if (conflictingOrigins.size >= 3) return false;
		}

		if (earlyBy > 6) {
			conflict += scan.weight;
			if (conflict > maxConflict) return false;
		}
	}

	return true;
}

function fitWallAtAngle(
	normalDeg: number,
	scans: readonly MapScan[],
	allScans: readonly MapScan[],
	accepted: readonly Line[],
	limits: MapFitLimits,
	best: WallFit | undefined,
): WallFit | undefined {
	const normal = normalDeg * DEG_TO_RAD;
	const nx = Math.cos(normal);
	const ny = Math.sin(normal);
	const tx = -ny;
	const ty = nx;
	const bins = new Map<number, WallVote[]>();

	for (const scan of scans) {
		const dot = nx * scan.ux + ny * scan.uy;
		if (Math.abs(dot) < 0.25) continue;

		const side = dot >= 0 ? 1 : -1;
		let dx = nx * side;
		let dy = ny * side;

		if (Math.abs(dot) < MAP_BEAM_COS) {
			const turn = scan.ux * dy - scan.uy * dx >= 0 ? 1 : -1;
			dx = scan.ux * MAP_BEAM_COS - turn * scan.uy * MAP_BEAM_SIN;
			dy = scan.uy * MAP_BEAM_COS + turn * scan.ux * MAP_BEAM_SIN;
		}

		const x = scan.x + scan.distance * dx;
		const y = scan.y + scan.distance * dy;
		const vote: WallVote = {
			scan,
			offset: x * nx + y * ny,
			along: x * tx + y * ty,
		};
		const bin = Math.floor(vote.offset / MAP_OFFSET_STEP);

		for (const key of [bin - 1, bin]) {
			const group = bins.get(key);
			if (group) group.push(vote);
			else bins.set(key, [vote]);
		}
	}

	for (const bin of bins.values()) {
		if (bin.length < limits.minPositions) continue;
		bin.sort((a, b) => a.along - b.along);

		let start = 0;

		for (let end = 1; end <= bin.length; end++) {
			if (
				end < bin.length &&
				bin[end].along - bin[end - 1].along <= limits.maxGap
			) {
				continue;
			}

			const votes = bin.slice(start, end);
			start = end;
			if (votes.length < limits.minPositions) continue;

			const lo = votes[0].along;
			const hi = votes[votes.length - 1].along;
			if (hi - lo < limits.minLength) continue;

			const weight = votes.reduce(
				(sum, vote) => sum + vote.scan.weight,
				0,
			);
			if (weight < limits.minScore || (best && weight <= best.score)) {
				continue;
			}

			const offset =
				votes.reduce(
					(sum, vote) => sum + vote.scan.weight * vote.offset,
					0,
				) / weight;

			const squaredError = votes.reduce(
				(sum, vote) =>
					sum + vote.scan.weight * (vote.offset - offset) ** 2,
				0,
			);
			if (Math.sqrt(squaredError / weight) > MAP_MAX_RMS) continue;

			const line: Line = {
				x1: nx * offset + tx * lo,
				y1: ny * offset + ty * lo,
				x2: nx * offset + tx * hi,
				y2: ny * offset + ty * hi,
			};

			if (overlapsAcceptedWall(line, accepted)) continue;

			const candidate = [line];
			const verified: WallVote[] = [];
			const scoreByOrigin = new Map<string, number>();
			let verifiedWeight = 0;

			for (const vote of votes) {
				const error = mapEchoError(vote.scan, candidate);
				if (error > MAP_ECHO_TOLERANCE) continue;

				verified.push(vote);
				verifiedWeight += vote.scan.weight;

				const quality =
					vote.scan.weight /
					(1 + (error / MAP_ECHO_SCORE_SCALE) ** 2);
				const previous = scoreByOrigin.get(vote.scan.origin) ?? 0;
				scoreByOrigin.set(
					vote.scan.origin,
					Math.max(previous, quality),
				);
			}

			if (scoreByOrigin.size < limits.minPositions) continue;

			const first = verified[0];
			const last = verified[verified.length - 1];
			if (
				!first ||
				!last ||
				last.along - first.along < limits.minLength
			) {
				continue;
			}

			const score = [...scoreByOrigin.values()].reduce(
				(sum, value) => sum + value,
				0,
			);
			if (score < limits.minScore || (best && score <= best.score))
				continue;

			if (
				respectsFreeSpace(
					line,
					allScans,
					verifiedWeight,
					limits.strictFreeSpace,
				)
			) {
				best = { line, normalDeg, score, votes: verified };
			}
		}
	}

	return best;
}

function rebuildExpectedLines(): void {
	const allScans = collectMapScans(SCANNED_DISTANCES);
	const lines: Line[] = [];
	let remaining = allScans;

	function findWalls(limits: MapFitLimits, angleStep: number): void {
		while (
			lines.length < MAP_MAX_LINES &&
			remaining.length >= limits.minPositions
		) {
			let best: WallFit | undefined;

			for (let deg = 0; deg < 180; deg += angleStep) {
				best = fitWallAtAngle(
					deg,
					remaining,
					allScans,
					lines,
					limits,
					best,
				);
			}

			if (!best) return;

			const coarseAngle = best.normalDeg;
			const fineSteps = Math.round(angleStep / 0.1);

			for (let step = -fineSteps; step <= fineSteps; step++) {
				best =
					fitWallAtAngle(
						coarseAngle + step * 0.1,
						remaining,
						allScans,
						lines,
						limits,
						best,
					) ?? best;
			}

			lines.push(best.line);
			const wall = [best.line];

			remaining = remaining.filter(
				(scan) => mapEchoError(scan, wall) > MAP_ECHO_TOLERANCE,
			);
		}
	}

	// Erst die langen, gut belegten Kanten.
	findWalls(
		{
			minPositions: MAP_MIN_POSITIONS,
			minLength: MAP_MIN_LENGTH,
			minScore: MAP_MIN_WEIGHT,
			maxGap: MAP_MAX_GAP,
			strictFreeSpace: false,
		},
		2,
	);

	// Dann kurze Kanten aus den noch nicht erklärten Echos.
	findWalls(
		{
			minPositions: 4,
			minLength: 18,
			minScore: 1.5,
			maxGap: 30,
			strictFreeSpace: true,
		},
		1,
	);

	EXPECTED_LINES.length = 0;
	EXPECTED_LINES.push(...lines);
}

/*

























*/

// MOVEMENT ALGORITHM
const NAV_GRID = 15;
const NAV_ROBOT_RADIUS = 8; // Auf deinen Roboter einstellen.
const NAV_BUFFER = 4;
const NAV_CLEARANCE = NAV_ROBOT_RADIUS + NAV_BUFFER;
const NAV_SCAN_STEP = 15;
const NAV_MAX_NODES = 1000;
const NAV_WALL_FOLLOW_RANGE = 60;

const NAV_MOVES = [
	[0, 1],
	[1, 1],
	[1, 0],
	[1, -1],
	[0, -1],
	[-1, -1],
	[-1, 0],
	[-1, 1],
	[1, 2],
	[2, 1],
	[2, -1],
	[1, -2],
	[-1, -2],
	[-2, -1],
	[-2, 1],
	[-1, 2],
] as const;

type NavNode = {
	gx: number;
	gy: number;
	scans?: Point[];
};

function normalizeHeading(angle: number): number {
	return ((angle % 360) + 360) % 360;
}

function headingDifference(a: number, b: number): number {
	return Math.abs(normalizeHeading(a - b + 180) - 180);
}

function scanAround(): Point[] {
	const points: Point[] = [];

	// Simulierter Rundumscan: Position bleibt gleich.
	// Die tatsächliche Fahrtrichtung wird dabei nicht verändert.
	for (let i = 0; i < 8; i++) {
		points.push(
			...getRoboDistances({
				...roboPosition,
				angle: normalizeHeading(roboPosition.angle + i * NAV_SCAN_STEP),
			}),
		);
	}

	return points;
}

function canDrive(
	scans: readonly Point[],
	heading: number,
	length: number,
): boolean {
	for (const scan of scans) {
		// In deiner Simulation heißt -1: kein Treffer bis MAX_DISTANCE.
		const range = scan.distance === -1 ? MAX_DISTANCE : scan.distance;
		if (!(range >= 0 && range <= MAX_DISTANCE)) return false;

		// Jede Messung sichert mindestens ihren Winkelbereich bis zur
		// Mitte zwischen ihr und den beiden benachbarten Sensorachsen ab.
		const delta =
			Math.max(
				0,
				headingDifference(scan.angle, heading) - NAV_SCAN_STEP / 2,
			) * DEG_TO_RAD;

		// Nächstmöglicher Wandpunkt in diesem Winkelbereich.
		const along = Math.cos(delta) * range;
		const across = Math.sin(delta) * range;
		const closestOnPath = Math.max(0, Math.min(length, along));

		if (Math.hypot(along - closestOnPath, across) <= NAV_CLEARANCE) {
			return false;
		}
	}

	return true;
}

function nearbyWallTangent(): { x: number; y: number } | undefined {
	let bestDistance = NAV_WALL_FOLLOW_RANGE;
	let best: { x: number; y: number } | undefined;

	for (const line of EXPECTED_LINES) {
		const dx = line.x2 - line.x1;
		const dy = line.y2 - line.y1;
		const length = Math.hypot(dx, dy);
		if (length === 0) continue;

		const ux = dx / length;
		const uy = dy / length;
		const px = roboPosition.x - line.x1;
		const py = roboPosition.y - line.y1;
		const along = Math.max(0, Math.min(length, px * ux + py * uy));
		const distance = Math.hypot(px - along * ux, py - along * uy);

		if (distance < bestDistance) {
			bestDistance = distance;
			best = { x: ux, y: uy };
		}
	}

	return best;
}

function createExplorer() {
	const originX = roboPosition.x;
	const originY = roboPosition.y;
	const stack: NavNode[] = [{ gx: 0, gy: 0 }];
	const visited = new Set<string>(["0,0"]);

	function routeTo(node: NavNode) {
		const dx = originX + node.gx * NAV_GRID - roboPosition.x;
		const dy = originY + node.gy * NAV_GRID - roboPosition.y;
		const length = Math.hypot(dx, dy);

		return {
			dx,
			dy,
			length,
			// Deine Konvention: 0° oben, 90° rechts.
			heading: normalizeHeading(Math.atan2(dx, dy) / DEG_TO_RAD),
		};
	}

	function driveTo(node: NavNode): void {
		const route = routeTo(node);
		roboPosition.angle = route.heading;
		driveForwards(route.length);
	}

	return function step(): { points: Point[]; done: boolean } {
		const current = stack[stack.length - 1];
		if (!current) return { points: [], done: true };

		// Nur beim ersten Besuch messen. Beim Rückweg sind die Scans bekannt.
		const points = current.scans === undefined ? scanAround() : [];
		const scans = (current.scans ??= points);
		const wall = nearbyWallTangent();

		let next: NavNode | undefined;
		let nextKey = "";
		let bestScore = Infinity;

		if (visited.size < NAV_MAX_NODES) {
			for (const [ox, oy] of NAV_MOVES) {
				const candidate = { gx: current.gx + ox, gy: current.gy + oy };
				const key = `${candidate.gx},${candidate.gy}`;
				if (visited.has(key)) continue;

				const route = routeTo(candidate);
				if (!canDrive(scans, route.heading, route.length)) continue;

				const turn = headingDifference(
					route.heading,
					roboPosition.angle,
				);
				const parallel = wall
					? Math.abs(
							(route.dx * wall.x + route.dy * wall.y) /
								route.length,
						)
					: 0;

				// Weniger drehen, kurze Fahrten und Wandparallelität bevorzugen.
				const score =
					turn / 180 + route.length / (4 * NAV_GRID) - 0.8 * parallel;

				if (score < bestScore) {
					bestScore = score;
					next = candidate;
					nextKey = key;
				}
			}
		}

		if (next) {
			visited.add(nextKey);
			stack.push(next);
			driveTo(next);
			return { points, done: false };
		}

		const parent = stack[stack.length - 2];
		if (!parent) return { points, done: true };

		// Dieselbe Strecke rückwärts abfahren, die vorher schon frei war.
		// Gilt für deinen statischen Raum und einen kreisförmigen Roboter.
		stack.pop();
		driveTo(parent);
		return { points, done: false };
	};
}

function degreeToRadient(degrees: number): number {
	return (degrees * Math.PI) / 180;
}
