import { writeMineFrame } from './view-frame.js';

export class MineViewWriter {
    #io;
    #rockShapes = new Map();
    #playedMarks = new Map();

    constructor(io) {
        this.#io = io;
    }

    reset(sceneChanged) {
        this.#rockShapes.clear();
        if (sceneChanged) this.#playedMarks.clear();
        this.#io.emitFrameBoundary({ type: 'resetView', sceneChanged });
    }

    publish(snapshot) {
        if (!snapshot) return;
        const shapes = [];
        const current = new Map();
        const rocks = snapshot.rocks.map(({ polygon, seam, ...rock }) => {
            current.set(rock.uid, rock.geometryRevision);
            if (
                !this.#rockShapes.has(rock.uid) ||
                this.#rockShapes.get(rock.uid) !== rock.geometryRevision
            )
                shapes.push({ uid: rock.uid, polygon, seam });
            return rock;
        });
        const marks = [];
        for (const mark of snapshot.marks) {
            if (this.#playedMarks.has(mark.eventId)) continue;
            this.#playedMarks.set(mark.eventId, mark.at);
            marks.push(mark);
        }
        for (const [id, at] of this.#playedMarks)
            if (snapshot.time - at > 10_000) this.#playedMarks.delete(id);
        if (marks.length) this.#io.emit({ type: 'marks', marks });

        const retired = [...this.#rockShapes.keys()].filter((uid) => !current.has(uid));
        if (shapes.length || retired.length)
            this.#io.emitFrameBoundary({ type: 'shapes', shapes, retired });
        this.#rockShapes = current;
        this.#io.publish((buffer) => writeMineFrame(buffer, { ...snapshot, rocks, marks: [] }));
    }
}
