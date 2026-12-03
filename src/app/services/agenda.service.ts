import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { CapacitorHttp } from '@capacitor/core';

import { Network } from './network';
import { OfflineSync } from './offline-sync';

export interface Actividad {
    id: number;
    titulo: string;
    categoria: string;
    fecha: string;
    fechaISO: string;
    icono: string;
    idRemoto?: string;
    estadoSync?: 'pendiente' | 'sincronizada';
}

export interface HistorialItem {
    id: number;
    titulo: string;
    categoria: string;
    fechaCompletado: string;
    fechaISO: string;
}

interface Envio {
    id: string;
    revision: string;
    actividad: Actividad | null;
}

interface EstadoAgenda {
    actividades: Actividad[];
    historial: HistorialItem[];
    pendientes: Envio[];
}

const KEY_PENDIENTES = 'agenda_integral_pendientes';
const KEY_HISTORIAL = 'agenda_integral_historial';
const KEY_ESTADO = 'agenda_integral_estado';
const URL_ACTIVIDADES = 'http://127.0.0.1:8787/actividades';

@Injectable({ providedIn: 'root' })
export class AgendaService {
    private readonly almacenamiento = inject(OfflineSync);
    private readonly red = inject(Network);
    private readonly estado = signal<EstadoAgenda>({ actividades: [], historial: [], pendientes: [] });
    private readonly cargado = signal(false);
    private readonly mensaje = signal('');
    readonly actividades = (): Actividad[] => this.estado().actividades;
    readonly historial = (): HistorialItem[] => this.estado().historial;
    readonly mensajeSync = this.mensaje.asReadonly();

    private readonly inicializacion = this.cargar();
    private escrituras = Promise.resolve();
    private enviando = false;
    private repetir = false;

    constructor() {
        effect(() => {
            const conectado = this.red.conectado();
            if (this.cargado() && conectado === true) {
            untracked(() => void this.sincronizarPendientes());
            }
        });
    }

    agregarActividad(titulo: string, categoria: string, fechaISO: string): Promise<void> {
        return this.modificar((estado) => {
            const id = estado.actividades.reduce(
            (siguiente, actividad) => Math.max(siguiente, actividad.id + 1),
            Date.now(),
            );
        const idRemoto = crypto.randomUUID();
        const nueva: Actividad = {
            id,
            titulo: titulo.trim(),
            categoria,
            fechaISO,
            fecha: this.formatearFechaHora(fechaISO),
            icono: this.obtenerIcono(categoria),
            idRemoto,
            estadoSync: 'pendiente',
            };
            estado.actividades = [nueva, ...estado.actividades];
            this.encolar(estado, idRemoto, nueva);
        });
    }

    editarActividad(id: number, titulo: string, categoria: string, fechaISO: string): Promise<void> {
        return this.modificar((estado) => {
            const actual = estado.actividades.find((actividad) => actividad.id === id);
            if (!actual) return;
            const idRemoto = actual.idRemoto ?? crypto.randomUUID();
            const editada: Actividad = {
                ...actual,
                titulo: titulo.trim(),
                categoria,
                fechaISO,
                fecha: this.formatearFechaHora(fechaISO),
                icono: this.obtenerIcono(categoria),
                idRemoto,
                estadoSync: 'pendiente',
                };
            estado.actividades = estado.actividades.map((actividad) => actividad.id === id ? editada : actividad);
        this.encolar(estado, idRemoto, editada);
        });
    }

    eliminarActividad(id: number): Promise<void> {
        return this.modificar((estado) => this.quitarActividad(estado, id));
    }

    completarActividad(id: number): Promise<void> {
        return this.modificar((estado) => {
            const tarea = this.quitarActividad(estado, id);
            if (!tarea) return;
            const hoyISO = new Date().toISOString().split('T')[0];
            const idHistorial = estado.historial.reduce(
            (siguiente, registro) => Math.max(siguiente, registro.id + 1),
            Date.now(),
            );
            estado.historial = [{
                id: idHistorial,
                titulo: tarea.titulo,
                categoria: tarea.categoria,
                fechaISO: hoyISO,
                fechaCompletado: this.formatearSoloFecha(hoyISO),
            }, ...estado.historial];
        });
    }

    reprogramarDesdeHistorial(item: HistorialItem, nuevaFechaISO: string): Promise<void> {
        return this.agregarActividad(item.titulo, item.categoria, nuevaFechaISO);
    }

    editarHistorial(id: number, titulo: string, categoria: string, fechaISO: string): Promise<void> {
        return this.modificar((estado) => {
            estado.historial = estado.historial.map((item) => item.id === id
                ? { ...item, titulo: titulo.trim(), categoria, fechaISO, fechaCompletado: this.formatearSoloFecha(fechaISO) }
                : item);
        });
    }

    eliminarHistorial(id: number): Promise<void> {
        return this.modificar((estado) => {
            estado.historial = estado.historial.filter((item) => item.id !== id);
        });
    }

    private quitarActividad(estado: EstadoAgenda, id: number): Actividad | undefined {
        const actividad = estado.actividades.find((item) => item.id === id);
        estado.actividades = estado.actividades.filter((item) => item.id !== id);
        if (actividad?.idRemoto) this.encolar(estado, actividad.idRemoto, null);
        return actividad;
    }

    private encolar(estado: EstadoAgenda, id: string, actividad: Actividad | null): void {
        estado.pendientes = [
            ...estado.pendientes.filter((envio) => envio.id !== id),
            { id, revision: crypto.randomUUID(), actividad },
        ];
    }

    private async cargar(): Promise<void> {
        try {
            let guardado = await this.almacenamiento.obtener<EstadoAgenda>(KEY_ESTADO);
            if (!guardado) {
                // Conserva actividades e historial de instalaciones anteriores.
                guardado = {
                    actividades: this.cargarPendientes(),
                    historial: this.cargarHistorial(),
                    pendientes: [],
                };
            await this.almacenamiento.guardar(KEY_ESTADO, guardado);
            }
            this.estado.set(guardado);
            this.cargado.set(true);
        } catch (error) {
            this.mensaje.set('No se pudo abrir el almacenamiento de la agenda.');
            console.error('Error al cargar la agenda:', error);
        }
    }

    private async modificar(cambio: (estado: EstadoAgenda) => void): Promise<void> {
        await this.escribir(cambio);
        if (this.red.conectado() === true && this.estado().pendientes.length > 0) {
            void this.sincronizarPendientes();
        }
    }

    private escribir(cambio: (estado: EstadoAgenda) => void): Promise<void> {
        // Serializa los cambios y publica el estado solo cuando la escritura termina.
        const escritura = this.escrituras.then(async () => {
            await this.inicializacion;
            if (!this.cargado()) throw new Error('Almacenamiento no disponible');
            const nuevo = { ...this.estado() };
            cambio(nuevo);
            await this.almacenamiento.guardar(KEY_ESTADO, nuevo);
            this.estado.set(nuevo);
        });
        this.escrituras = escritura.catch(() => undefined);
        return escritura;
    }

    private async sincronizarPendientes(): Promise<void> {
        if (this.enviando) {
            this.repetir = true;
            return;
        }
            if (!this.estado().pendientes.length) return;

        this.enviando = true;
            try {
                while (this.red.conectado() === true) {
                    const envio = this.estado().pendientes[0];
                    if (!envio) {
                        this.mensaje.set('Sincronización completada.');
                        break;
                    }
                    this.mensaje.set('Sincronizando actividades…');
                    const datos = envio.actividad;
                    const respuesta = await CapacitorHttp.request({
                        url: `${URL_ACTIVIDADES}/${envio.id}`,
                        method: datos ? 'PUT' : 'DELETE',
                        headers: datos ? { 'Content-Type': 'application/json' } : {},
                        data: datos
                            ? {
                                titulo: datos.titulo,
                                categoria: datos.categoria,
                                fechaISO: datos.fechaISO,
                            }
                            : undefined,
                        connectTimeout: 8000,
                        readTimeout: 8000,
                    });

                    if (respuesta.status < 200 || respuesta.status >= 300) {
                        throw new Error(`El servidor respondió HTTP ${respuesta.status}`);
                    }
                    await this.escribir((estado) => {
                        // Una confirmación antigua no puede borrar una edición más reciente.
                        if (!estado.pendientes.some((item) => item.revision === envio.revision)) return;
                        estado.pendientes = estado.pendientes.filter((item) => item.revision !== envio.revision);
                        estado.actividades = estado.actividades.map((item) => item.idRemoto === envio.id
                        ? { ...item, estadoSync: 'sincronizada' }
                        : item);
                    });
                }
                if (this.estado().pendientes.length > 0 && this.red.conectado() !== true) {
                    this.mensaje.set('Hay actividades pendientes de sincronizar.');
                }
            } catch (error: unknown) {
                const detalle = error instanceof Error ? error.message : String(error);
                this.mensaje.set(`El envío quedó pendiente. ${detalle}`);
                console.error('[AP4] Error de sincronización:', error);
            } finally {
                this.enviando = false;
                const reintentar = this.repetir;
                this.repetir = false;
                if (reintentar && this.red.conectado() === true) void this.sincronizarPendientes();
            }
    }

    private cargarPendientes(): Actividad[] {
        const guardado = localStorage.getItem(KEY_PENDIENTES);
        if (guardado) return JSON.parse(guardado) as Actividad[];

        return [
        {
                id: 1,
                titulo: 'Examen de Programación',
                categoria: 'Estudios',
                fecha: '20 nov, 07:15 pm',
                fechaISO: '2026-11-20T19:15',
                icono: 'book-outline',
            },
            { 
                id: 2,
                titulo: 'Reunión con Ramón',
                categoria: 'Trabajo',
                fecha: '21 nov, 10:30 am',
                fechaISO: '2026-11-21T10:30',
                icono: 'briefcase-outline',
            },
            {
                id: 3,
                titulo: 'Comprar Despensa',
                categoria: 'Compras',
                fecha: '22 nov, 08:30 pm',
                fechaISO: '2026-11-22T20:30',
                icono: 'cart-outline',
            },
            {
                id: 4,
                titulo: 'Pagar Wi-Fi',
                categoria: 'Gastos Hogar',
                fecha: '30 nov, 08:30 pm',
                fechaISO: '2026-11-30T20:30',
                icono: 'wifi-outline',
            },
        ];
    }

    private cargarHistorial(): HistorialItem[] {
        const guardado = localStorage.getItem(KEY_HISTORIAL);
        if (guardado) return JSON.parse(guardado) as HistorialItem[];
        return [
            {
                id: 1,
                titulo: 'Diplomado en Mandos Medios',
                categoria: 'Estudios',
                fechaCompletado: '10 nov, 2026',
                fechaISO: '2026-11-10',
            },
            {
                id: 2,
                titulo: 'Certificación en Manejo de Químicos',
                categoria: 'Trabajo',
                fechaCompletado: '17 oct, 2026',
                fechaISO: '2026-10-17',
            },
            {
                id: 3,
                titulo: 'Examen de conducir',
                categoria: 'Personal',
                fechaCompletado: '01 oct, 2026',
                fechaISO: '2026-10-01',
            },
            {
                id: 4,
                titulo: 'Chequeo dental',
                categoria: 'Salud',
                fechaCompletado: '20 sep, 2026',
                fechaISO: '2026-09-20',
            },
        ];
    }

    private obtenerIcono(categoria: string): string {
        const mapa: Record<string, string> = {
            Estudios: 'book-outline',
            Trabajo: 'briefcase-outline',
            Compras: 'cart-outline',
            'Gastos Hogar': 'wifi-outline',
            Personal: 'person-outline',
            Salud: 'medkit-outline',
            };
        return mapa[categoria] ?? 'calendar-outline';
    }

    private formatearFechaHora(fechaISO: string): string {
    const fecha = new Date(fechaISO);
    if (Number.isNaN(fecha.getTime())) return fechaISO;
    return fecha.toLocaleDateString('es-ES', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
    });
    }

    private formatearSoloFecha(fechaISO: string): string {
    const fecha = new Date(`${fechaISO}T00:00:00`);
    if (Number.isNaN(fecha.getTime())) return fechaISO;
    return fecha.toLocaleDateString('es-ES', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
    });
    }
}