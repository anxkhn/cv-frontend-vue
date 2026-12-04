import { setup } from '../src/setup';
import load from '../src/data/load';
import circuits from './circuits/conflict-circuitdata.json';
import {
    play, update, errorDetectedGet, errorDetectedSet, errorFromConflictGet, forceResetNodesSet,
} from '../src/engine';
import { focusConflict, reportStackLimit, startConflictCheck } from '../src/conflict';
import Scope, { scopeList, switchCircuit } from '../src/circuit';
import undo from '../src/data/undo';
import redo from '../src/data/redo';
import { scheduleBackup } from '../src/data/backupCircuit';
import { clockTick, showError } from '../src/utils';
import { deleteSelected } from '../src/ux';
import Node from '../src/node';
import Adder from '../src/modules/Adder';
import Input from '../src/modules/Input';
import { simulationArea } from '../src/simulationArea';
import ConflictMessage from '#/components/ConflictMessage.vue';
import { useState } from '#/store/SimulatorStore/state';
import { nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { mount } from '@vue/test-utils';
import { createRouter, createWebHistory } from 'vue-router';
import i18n from '#/locales/i18n';
import { routes } from '#/router';
import vuetify from '#/plugins/vuetify';
import simulator from '#/pages/simulator.vue';

vi.mock('codemirror', async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...actual,
        fromTextArea: vi.fn(() => ({ setValue: () => { } })),
    };
});

vi.mock('codemirror-editor-vue3', () => ({
    defineSimpleMode: vi.fn(),
}));

function copy(data) {
    return JSON.parse(JSON.stringify(data));
}

// The contention circuit plus a clean second tab
function twoTabs() {
    const data = copy(circuits.contention);
    data.scopes.push(copy(circuits.bitwidth.scopes[0]));
    data.orderedTabs.push('2001');
    return data;
}

// The contention circuit twice, on two separate buses (inputs A, B and A2, B2)
function twoNets() {
    const data = copy(circuits.contention);
    const scope = data.scopes[0];
    const offset = scope.allNodes.length;
    const shift = (element) => {
        const nodes = {};
        Object.keys(element.customData.nodes).forEach((pin) => { nodes[pin] = element.customData.nodes[pin] + offset; });
        return {
            ...element, y: element.y + 300, label: `${element.label}2`, customData: { ...element.customData, nodes },
        };
    };
    scope.allNodes.push(...scope.allNodes.map((node) => ({
        ...node,
        connections: node.connections.map((i) => i + offset),
        y: node.type === 2 ? node.y + 300 : node.y,
    })));
    scope.Input.push(...scope.Input.map(shift));
    scope.Output.push(...scope.Output.map(shift));
    return data;
}

// The bitwidth circuit with the NotGate input wired through two bends
function bentWires() {
    const data = copy(circuits.bitwidth);
    const scope = data.scopes[0];
    scope.Input[0].y = 120;
    scope.allNodes[0].connections = [4];
    scope.allNodes[1].connections = [5];
    scope.allNodes.push(
        {
            x: 150, y: 120, type: 2, bitWidth: 1, label: '', connections: [0, 5],
        },
        {
            x: 150, y: 150, type: 2, bitWidth: 1, label: '', connections: [4, 1],
        },
    );
    return data;
}

// The contention circuit with an unpowered NotGate "U" whose output is on the bus
function withIdleGate() {
    const data = copy(circuits.contention);
    const scope = data.scopes[0];
    const inp = scope.allNodes.length;
    scope.allNodes.push(
        {
            x: -10, y: 0, type: 0, bitWidth: 1, label: '', connections: [],
        },
        {
            x: 20, y: 0, type: 1, bitWidth: 1, label: '', connections: [5],
        },
    );
    scope.allNodes[5].connections.push(inp + 1);
    scope.NotGate = [{
        x: 220,
        y: 250,
        objectType: 'NotGate',
        label: 'U',
        direction: 'RIGHT',
        labelDirection: 'LEFT',
        propagationDelay: 0,
        customData: { nodes: { inp1: inp, output1: inp + 1 }, constructorParamaters: ['RIGHT', 1] },
    }];
    return data;
}

describe('Conflict error messages', () => {
    let pinia;
    let router;

    beforeAll(async () => {
        pinia = createPinia();
        setActivePinia(pinia);

        router = createRouter({
            history: createWebHistory(),
            routes,
        });

        const elem = document.createElement('div')

        if (document.body) {
            document.body.appendChild(elem)
        }

        global.document.createRange = vi.fn(() => ({
            setEnd: vi.fn(),
            setStart: vi.fn(),
            getBoundingClientRect: vi.fn(() => ({
                x: 0,
                y: 0,
                width: 0,
                height: 0,
                top: 0,
                right: 0,
                bottom: 0,
                left: 0,
            })),
            getClientRects: vi.fn(() => ({
                item: vi.fn(() => null),
                length: 0,
                [Symbol.iterator]: vi.fn(() => []),
            })),
        }));

        global.globalScope = global.globalScope || {};

        mount(simulator, {
            global: {
                plugins: [pinia, router, i18n, vuetify],
            },
            attachTo: elem,
        });

        setup();
    });

    function simulate(scope) {
        errorDetectedSet(false);
        play(scope);
    }

    const conflictMessage = () => useState().conflictMessage;
    const shownAlert = () => [...document.querySelectorAll('#MessageDiv .alert-danger')]
        .find((alert) => alert.querySelector('.btn-danger'));

    test('contention message names the drivers, stays and clears when resolved', async () => {
        load(circuits.contention);
        simulate();
        expect(conflictMessage()).toBe('');

        globalScope.Input[1].state = 1;
        simulate();
        expect(conflictMessage()).toContain('Contention Error: Input "A" and Input "B" drive the same wire with different values');

        // Other errors fade, the conflict message stays
        showError('Some other error');
        vi.advanceTimersByTime(10000);
        await nextTick();
        expect(conflictMessage()).toContain('Contention Error');
        expect(shownAlert().textContent).toContain('Input "A" and Input "B"');
        expect(shownAlert().querySelector('.btn-danger').textContent).toBe('Show');
        expect(errorDetectedGet()).toBe(true);

        globalScope.Input[1].state = 0;
        simulate();
        expect(conflictMessage()).toBe('');
    });

    test('closed message is not shown again while the conflict lasts', async () => {
        load(circuits.contention);
        globalScope.Input[1].state = 1;
        simulate();
        await nextTick();
        shownAlert().querySelector('.close').click();
        expect(conflictMessage()).toBe('');
        simulate();
        expect(conflictMessage()).toBe('');

        globalScope.Input[1].state = 0;
        simulate();
        globalScope.Input[1].state = 1;
        simulate();
        expect(conflictMessage()).toContain('Contention Error');
    });

    test('separate buses are described separately', () => {
        load(twoNets());
        globalScope.Input[1].state = 1;
        globalScope.Input[3].state = 1;
        simulate();
        expect(conflictMessage()).toContain('Input "A" and Input "B" drive the same wire with different values');
        expect(conflictMessage()).toContain('Input "A2" and Input "B2" drive the same wire with different values');
        expect(conflictMessage()).not.toMatch(/Input "A" and Input "A2"|Input "A", /);
    });

    test('closing a message does not hide a conflict on another bus', async () => {
        load(twoNets());
        globalScope.Input.forEach((input) => input.setLabel(''));
        globalScope.Input[1].state = 1;
        simulate();
        expect(conflictMessage()).toContain('Input and Input drive the same wire');
        await nextTick();
        shownAlert().querySelector('.close').click();

        globalScope.Input[1].state = 0;
        globalScope.Input[3].state = 1;
        simulate();
        expect(conflictMessage()).toContain('Contention Error');
    });

    test('an element whose output only receives the bus value is not named as a driver', () => {
        load(withIdleGate());
        globalScope.Input[1].state = 1;
        simulate();
        expect(conflictMessage()).toContain('Input "A" and Input "B" drive the same wire');
        expect(conflictMessage()).not.toContain('NotGate');
    });

    test('bitwidth message names the pins and their widths', () => {
        load(circuits.bitwidth);
        globalScope.NotGate[0].newBitWidth(2);
        simulate();
        expect(conflictMessage()).toContain('Input "C" (1 bit)');
        expect(conflictMessage()).toContain('NotGate "N" (2 bits)');

        globalScope.NotGate[0].newBitWidth(1);
        simulate();
        expect(conflictMessage()).toBe('');
    });

    test('contention inside a subcircuit names the subcircuit and can be focused', async () => {
        const data = copy(circuits.subcircuit);
        data.scopes[0].name = 'Inner & <b>Co</b>';
        load(data);
        globalScope.Input[0].state = 0;
        simulate();
        expect(conflictMessage()).toContain('ConstantVal "K" in subcircuit "Inner & Co"');
        expect(conflictMessage()).toContain('Input "P"');
        await nextTick();
        expect(shownAlert().querySelector('b')).toBeNull();

        const sub = globalScope.SubCircuit[0];
        globalScope.ox = -5000;
        globalScope.oy = -5000;
        shownAlert().querySelector('.btn-danger').click();
        expect(Math.abs(sub.x * globalScope.scale + globalScope.ox - width / 2)).toBeLessThan(200 * globalScope.scale);
        expect(Math.abs(sub.y * globalScope.scale + globalScope.oy - height / 2)).toBeLessThan(200 * globalScope.scale);

        globalScope.Input[0].state = 1;
        simulate();
        expect(conflictMessage()).toBe('');
    });

    test('the message belongs to the circuit it was found in', () => {
        load(twoTabs());
        globalScope.Input[1].state = 1;
        simulate();
        const warning = conflictMessage();
        expect(warning).toContain('Input "B"');

        switchCircuit('2001');
        update();
        expect(globalScope).toBe(scopeList[2001]);
        expect(conflictMessage()).toBe('');
        const { ox, oy } = globalScope;
        focusConflict();
        expect([globalScope.ox, globalScope.oy]).toEqual([ox, oy]);
        // The conflict of the other circuit does not pause this one
        expect(errorDetectedGet()).toBe(false);
        expect(globalScope.Output[0].inp1.value).toBe(1);
        globalScope.Input[0].state = 1;
        play();
        expect(globalScope.Output[0].inp1.value).toBe(0);

        // Back on the first circuit the conflict is found again
        switchCircuit('1001');
        update();
        expect(conflictMessage()).toBe(warning);
        expect(errorDetectedGet()).toBe(true);
    });

    test('a conflict that lasts is simulated again only after a change', () => {
        load(twoTabs());
        globalScope.Input[1].state = 1;
        simulate();
        switchCircuit('2001');
        update();
        switchCircuit('1001');
        update();
        expect(errorDetectedGet()).toBe(true);
        const runs = vi.spyOn(simulationArea.simulationQueue, 'reset');
        simulationArea.clockEnabled = true;
        for (let i = 0; i < 5; i++) {
            clockTick();
            update();
        }
        expect(runs).not.toHaveBeenCalled();
        expect(conflictMessage()).toContain('Contention Error');
        runs.mockRestore();
    });

    test('deleting a wire of the conflict simulates again', () => {
        load(circuits.contention);
        globalScope.Input[1].state = 1;
        simulate();
        expect(conflictMessage()).toContain('Contention Error');
        const b = globalScope.Input[1].output1;
        simulationArea.lastSelected = globalScope.wires.find((wire) => wire.node1 === b || wire.node2 === b);
        deleteSelected();
        update();
        expect(b.connections.length).toBe(0);
        expect(conflictMessage()).toBe('');
        expect(errorDetectedGet()).toBe(false);
    });

    test('loading a project with a conflict shows it', () => {
        const data = copy(circuits.contention);
        data.scopes[0].Input[1].customData.values.state = 1;
        load(data);
        update();
        expect(conflictMessage()).toContain('Contention Error');
        load(data);
        update();
        expect(conflictMessage()).toContain('Contention Error');
        expect(errorDetectedGet()).toBe(true);
    });

    test('simulating another circuit leaves the shown message alone', () => {
        load(twoTabs());
        globalScope.Input[1].state = 1;
        simulate();
        const warning = conflictMessage();

        simulate(scopeList[2001]);
        update();
        expect(conflictMessage()).toBe(warning);

        scopeList[2001].NotGate[0].newBitWidth(2);
        simulate(scopeList[2001]);
        update();
        expect(conflictMessage()).toBe(warning);

        switchCircuit('2001');
        update();
        expect(conflictMessage()).toContain('NotGate "N" (2 bits)');
        expect(conflictMessage()).not.toContain('in subcircuit');
    });

    test('undo drops the message of the replaced circuit', () => {
        load(circuits.contention);
        scheduleBackup();
        globalScope.Input[1].state = 1;
        scheduleBackup();
        simulate();
        expect(conflictMessage()).toContain('Contention Error');

        undo();
        update();
        expect(conflictMessage()).toBe('');
        expect(globalScope.Input[1].state).toBe(0);
    });

    test('contention across paired tunnels names the drivers on both sides', () => {
        load(circuits.tunnel);
        globalScope.Input[1].state = 1;
        simulate();
        expect(conflictMessage()).toContain('Input "A" and Input "B" drive the same wire with different values');
    });

    test('tunnel bitwidth mismatch gets a persistent message', () => {
        load(circuits.tunnel);
        // Tunnels keep their widths in sync, so make one disagree directly
        globalScope.Input[1].newBitWidth(2);
        globalScope.Tunnel[1].bitWidth = 2;
        globalScope.Tunnel[1].inp1.bitWidth = 2;
        forceResetNodesSet(true);
        simulate();
        expect(conflictMessage()).toContain('BitWidth Error: Input "A" (1 bit), Input "B" (2 bits), Tunnel "T" (1 bit) and Tunnel "T" (2 bits) are connected');
        vi.advanceTimersByTime(10000);
        expect(conflictMessage()).toContain('BitWidth Error');
    });

    test('a runaway simulation names the last simulated element', () => {
        // Loading simulates it
        errorDetectedSet(false);
        load(circuits.loop);
        expect(conflictMessage()).toContain('Simulation Stack limit exceeded');
        expect(conflictMessage()).toContain('last simulated: NorGate "L"');
    });

    test('a runaway simulation ending on a wire inside a subcircuit points at the subcircuit', () => {
        load(circuits.subcircuit);
        simulate();
        const sub = globalScope.SubCircuit[0];
        startConflictCheck(globalScope);
        reportStackLimit(sub.localScope.nodes[0]);
        expect(conflictMessage()).toContain('last simulated: the wire connected to');
        expect(conflictMessage()).toContain('in subcircuit "Inner"');
        globalScope.ox = -5000;
        globalScope.oy = -5000;
        focusConflict();
        expect(Math.abs(sub.x * globalScope.scale + globalScope.ox - width / 2)).toBeLessThan(200 * globalScope.scale);
    });

    test('the message component used by the embed page shows the message', async () => {
        load(circuits.contention);
        globalScope.Input[1].state = 1;
        simulate();
        const wrapper = mount(ConflictMessage, { global: { plugins: [pinia, i18n] } });
        expect(wrapper.text()).toContain('Input "A" and Input "B" drive the same wire');
        expect(wrapper.find('.btn-danger').text()).toBe('Show');
        await wrapper.find('.close').trigger('click');
        expect(wrapper.find('.alert').exists()).toBe(false);
        wrapper.unmount();
    });

    test('changing a width that is still wrong keeps the message', () => {
        load(bentWires());
        const gate = globalScope.NotGate[0];
        gate.newBitWidth(2);
        forceResetNodesSet(true);
        simulate();
        expect(conflictMessage()).toContain('NotGate "N" (2 bits)');

        gate.newBitWidth(3);
        update();
        expect(conflictMessage()).toContain('NotGate "N" (3 bits)');
        expect(errorDetectedGet()).toBe(true);
    });

    test('a click on the canvas does not hide a width fault behind bends', () => {
        load(bentWires());
        globalScope.NotGate[0].newBitWidth(2);
        forceResetNodesSet(true);
        simulate();
        expect(conflictMessage()).toContain('NotGate "N" (2 bits)');
        // What a click on the canvas does
        simulate();
        expect(conflictMessage()).toContain('NotGate "N" (2 bits)');
        expect(errorDetectedGet()).toBe(true);
    });

    test('fixing a width behind bends simulates the circuit again', () => {
        load(bentWires());
        const gate = globalScope.NotGate[0];
        gate.newBitWidth(2);
        forceResetNodesSet(true);
        simulate();
        expect(conflictMessage()).toContain('BitWidth Error');

        gate.newBitWidth(1);
        update();
        expect(conflictMessage()).toBe('');
        expect(errorDetectedGet()).toBe(false);
        expect(gate.inp1.value).toBe(0);
        expect(globalScope.Output[0].inp1.value).toBe(1);
    });

    test('swapping wires between two buses is an edit', () => {
        load(twoNets());
        globalScope.Input[1].state = 1;
        globalScope.Input[2].state = 1;
        simulate();
        expect(conflictMessage()).toContain('Input "A" and Input "B"');
        expect(conflictMessage()).toContain('Input "A2" and Input "B2"');

        // B joins A2 and B2 joins A: each bus now agrees, with the same number of wires
        const swapped = [1, 3].map((i) => globalScope.Input[i].output1);
        const junctions = swapped.map((node) => node.connections[0]);
        swapped.forEach((node) => globalScope.wires.find((wire) => wire.node1 === node || wire.node2 === node).delete());
        swapped[0].connect(junctions[1]);
        swapped[1].connect(junctions[0]);
        update();
        expect(conflictMessage()).toBe('');
        expect(errorDetectedGet()).toBe(false);
    });

    test('renaming a paired tunnel is an edit', () => {
        load(circuits.tunnel);
        globalScope.Input[1].state = 1;
        simulate();
        expect(conflictMessage()).toContain('Contention Error');

        globalScope.Tunnel[1].setIdentifier('S');
        update();
        expect(conflictMessage()).toBe('');
        expect(errorDetectedGet()).toBe(false);
    });

    test('a run of another circuit does not use up the retry of a width fault', () => {
        load(bentWires());
        globalScope.NotGate[0].newBitWidth(2);
        forceResetNodesSet(true);
        simulate();
        expect(conflictMessage()).toContain('NotGate "N" (2 bits)');

        simulate(new Scope('Other'));
        play();
        expect(conflictMessage()).toContain('NotGate "N" (2 bits)');
        expect(errorDetectedGet()).toBe(true);
    });

    test('a closed message is shown again when drivers move to the other bus', async () => {
        load(twoNets());
        globalScope.Input[1].state = 1;
        globalScope.Input[3].state = 1;
        simulate();
        await nextTick();
        shownAlert().querySelector('.close').click();
        expect(conflictMessage()).toBe('');

        // B joins A2 and B2 joins A: both buses still conflict, between other drivers
        const swapped = [1, 3].map((i) => globalScope.Input[i].output1);
        const junctions = swapped.map((node) => node.connections[0]);
        swapped.forEach((node) => globalScope.wires.find((wire) => wire.node1 === node || wire.node2 === node).delete());
        swapped[0].connect(junctions[1]);
        swapped[1].connect(junctions[0]);
        update();
        expect(conflictMessage()).toContain('Input "A" and Input "B2"');
        expect(conflictMessage()).toContain('Input "A2" and Input "B"');
        expect(errorDetectedGet()).toBe(true);
    });

    test('a closed message is shown again when a driver moves to another pin of the same element', async () => {
        load(circuits.contention);
        const scope = globalScope;
        const adder = new Adder(200, 320, scope);
        const a = new Input(100, 310, scope);
        const b = new Input(100, 320, scope);
        const high = new Input(300, 320, scope, 'LEFT');
        high.label = 'High';
        high.state = 1;
        a.output1.connect(adder.inpA);
        b.output1.connect(adder.inpB);
        high.output1.connect(adder.sum);
        simulate();
        await nextTick();
        expect(conflictMessage()).toContain('Adder and Input "High"');
        shownAlert().querySelector('.close').click();
        expect(conflictMessage()).toBe('');

        scope.wires.find((wire) => [wire.node1, wire.node2].includes(adder.sum)).delete();
        high.output1.connect(adder.carryOut);
        update();
        expect(errorDetectedGet()).toBe(true);
        expect(conflictMessage()).toContain('Adder and Input "High"');
    });

    test('a failed undo or redo keeps a conflict pause that an edit lifts', () => {
        load(bentWires());
        const gate = globalScope.NotGate[0];
        gate.newBitWidth(2);
        forceResetNodesSet(true);
        simulate();
        expect(conflictMessage()).toContain('NotGate "N" (2 bits)');

        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        globalScope.backups = ['not a circuit', '{}'];
        undo();
        expect(errorFromConflictGet()).toBe(true);
        globalScope.history = ['not a circuit'];
        redo();
        expect(errorFromConflictGet()).toBe(true);
        consoleError.mockRestore();

        gate.newBitWidth(1);
        update();
        expect(conflictMessage()).toBe('');
        expect(errorDetectedGet()).toBe(false);
        expect(globalScope.Output[0].inp1.value).toBe(1);
    });

    test('a closed message stays closed when a wire is added to the bus', async () => {
        load(circuits.contention);
        globalScope.Input[1].state = 1;
        simulate();
        await nextTick();
        shownAlert().querySelector('.close').click();
        expect(conflictMessage()).toBe('');

        const bend = new Node(300, 150, 2, globalScope.root, 1);
        bend.connect(globalScope.Input[0].output1.connections[0]);
        update();
        expect(conflictMessage()).toBe('');
        expect(errorDetectedGet()).toBe(true);
    });

    test('other errors still pause the simulation after a tab change', () => {
        load(twoTabs());
        globalScope.Input[1].state = 1;
        simulate();
        // A click on the canvas lifts the pause, then another error is raised
        errorDetectedSet(false);
        showError('Some other error');

        switchCircuit('2001');
        update();
        expect(errorDetectedGet()).toBe(true);
        const output = globalScope.Output[0].inp1;
        globalScope.Input[0].state = 1;
        play();
        expect(output.value).toBe(1);

        errorDetectedSet(false);
        play();
        expect(output.value).toBe(0);
    });

    test('editing a circuit not on screen leaves the pause of the shown one', () => {
        load(twoTabs());
        const main = globalScope;
        main.Input[1].state = 1;
        simulate();
        switchCircuit('2001');
        update();
        showError('Some other error');

        const b = main.Input[1].output1;
        main.wires.find((wire) => wire.node1 === b || wire.node2 === b).delete();
        update();
        expect(errorDetectedGet()).toBe(true);
    });
});
