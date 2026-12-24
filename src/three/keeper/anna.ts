import annaUrl from '../../assets/keeper/anna.glb?url';
import { loadCharacter } from '../character/load';
import { characterDims } from '../character/rig';
import type * as THREE from 'three';

/** Anna is scaled a touch so the cartoon's pose library, goal-relative timing and reach all stay valid. */
export const ANNA_SCALE = 1.05;
export const loadAnna = () => loadCharacter(annaUrl);
export const annaDims = (scene: THREE.Object3D) => characterDims(scene, ANNA_SCALE);
