import { writeMineFrame } from './view-frame.js';

export class MineViewWriter {
    #io;
    #rockShapes = new Map();
    #playedMarks = new Map();
    #compareAfterRollback = false;

    constructor(io) {
        this.#io = io;
    }

    reset(sceneChanged) {
        if (sceneChanged) {
            this.#rockShapes.clear();
            this.#playedMarks.clear();
        }
        this.#compareAfterRollback = !sceneChanged;
        this.#io.emitFrameBoundary({ type: 'resetView', sceneChanged });
    }

    publish(snapshot) {
        if (!snapshot) return;
        const shapes = [];
        const current = new Map();
        const rocks = snapshot.rocks.map(({ polygon, seam, cracks, ...rock }) => {
            const previous = this.#rockShapes.get(rock.uid);
            const revision = rock.geometryRevision;
            if (previous?.revision === revision && previous && !this.#compareAfterRollback) {
                current.set(rock.uid, previous);
                return rock;
            }
            // A corrected timeline can reuse a revision number for a different crack.
            const signature = JSON.stringify([polygon, seam, cracks]);
            current.set(rock.uid, { revision, signature });
            if (previous?.signature !== signature)
                shapes.push({ uid: rock.uid, polygon, seam, cracks });
            return rock;
        });
        this.#compareAfterRollback = false;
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
