
import { Injectable, signal } from '@angular/core';
import { Storage } from '@ionic/storage';

@Injectable({
    providedIn: 'root',
})
export class OfflineSync {

    private readonly storage = new Storage({
        name: 'agenda_integral_db',
    });

    private readonly inicializacion = this.storage.create();

    readonly pendientes = signal<number>(0);
    readonly sincronizando = signal<boolean>(false);

    readonly mensaje = signal<string>('');

  // Guardar información en Ionic Storage
    async guardar(clave: string, datos: unknown): Promise<void> {
        const db = await this.inicializacion;

        await db.set(clave, datos);
    }

  // Recuperar información almacenada
    async obtener<T>(clave: string): Promise<T | null> {
        const db = await this.inicializacion;

        return (await db.get(clave)) ?? null;
    }

  // Eliminar información específica
    async eliminar(clave: string): Promise<void> {
        const db = await this.inicializacion;

        await db.remove(clave);
    }
}