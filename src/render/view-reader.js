import { createMinePresentation } from './playback.js';
import { readMineFrame } from '../online/view-frame.js';

export class MineViewReader {
    #shapes = new Map();
    #marks = new Map();
    #presentation;

    constructor(options) {
        this.#presentation = createMinePresentation(options);
    }

    accept(event) {
        if (event.type === 'resetView') {
            if (event.sceneChanged) {
                this.#shapes.clear();
                this.#marks.clear();
            }
            this.#presentation.reset(event.sceneChanged);
        } else if (event.type === 'shapes') {
            for (const uid of event.retired) this.#shapes.delete(uid);
            for (const { uid, polygon, seam, cracks } of event.shapes)
                this.#shapes.set(uid, { polygon, seam, cracks });
        } else if (event.type === 'marks') {
            for (const mark of event.marks) this.#marks.set(mark.eventId, mark);
        } else {
            return false;
        }
        return true;
    }

    read(buffer, now) {
        const view = readMineFrame(buffer);
        for (const rock of view.rocks) {
            const shape = this.#shapes.get(rock.uid);
            if (!shape) return;
            Object.assign(rock, shape);
        }
        for (const [id, mark] of this.#marks) {
            const age = view.time - mark.at;
            if (age > 10_000) this.#marks.delete(id);
            if (age >= 0 && age < Math.max(580, mark.durationMs ?? 0)) view.marks.push(mark);
        }
        this.#presentation.push(view, now);
    }

    sample(now) {
        return this.#presentation.sample(now);
    }
}
