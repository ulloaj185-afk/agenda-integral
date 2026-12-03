import { Injectable, signal, type OnDestroy } from '@angular/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { Network as CapacitorNetwork } from '@capacitor/network';
import type { ConnectionStatus } from '@capacitor/network';


@Injectable({ providedIn: 'root' })
export class Network implements OnDestroy {
    readonly conectado = signal<boolean | null>(null);
    readonly tipoConexion = signal<string>('unknown');
    private listener?: PluginListenerHandle;
    private destruido = false;

    constructor() { void this.inicializar(); }

    private async inicializar(): Promise<void> {
        try {
            const listener = await CapacitorNetwork.addListener('networkStatusChange',
            status => this.actualizarEstado(status));
        if (this.destruido) { await listener.remove(); return; }
        this.listener = listener;
        await this.verificarConexion();
        } catch (error) {
        console.error('Error al detectar la red:', error);
        }
    }

    private actualizarEstado(status: ConnectionStatus): void {
        if (this.destruido) return;
        this.conectado.set(status.connected);
        this.tipoConexion.set(status.connectionType);
    }

    async verificarConexion(): Promise<boolean> {
        const status = await CapacitorNetwork.getStatus();
        this.actualizarEstado(status);
        return status.connected;
    }

    ngOnDestroy(): void {
        this.destruido = true;
        void this.listener?.remove().catch(console.error);
    }
}
