<template>
    <div v-if="useState().conflictMessage" class="alert alert-danger" role="alert">
        {{ useState().conflictMessage }}
        <button type="button" class="btn btn-sm btn-danger" @click="focusConflict()">{{ $t('simulator.show_conflict') }}</button>
        <button type="button" class="close" aria-label="Close" @click="dismissConflict()"><span aria-hidden="true">&times;</span></button>
    </div>
</template>

<script lang="ts" setup>
import { useState } from '#/store/SimulatorStore/state'
import { dismissConflict, focusConflict } from '#/simulator/src/conflict'
</script>
