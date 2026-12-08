// Red por módulo (seguro 1, paso 1): si un módulo truena al pintarse,
// solo ese módulo muestra el aviso y el resto de la app sigue. React
// solo ofrece esta red como componente de clase: getDerivedStateFromError
// cambia a estado de fallo y componentDidCatch registra el error.
// La red NO traga el error en silencio: queda en consola con el módulo.
// Límites honestos: solo atrapa errores al pintar (render, métodos de
// ciclo de vida y constructores de los hijos). No atrapa errores en
// manejadores de botón ni en peticiones asíncronas: esos se atrapan con
// try/catch en el manejador. Tampoco atrapa un error en la propia red.
//
// Por qué los módulos se pasan como función (prop `render`) y no como
// hijos en línea: el JSX de cada rama se evalúa en el render de App
// (mapas y lecturas de datos al construir los hijos). Si ese código
// truena, el error es del render de App y la red —que es hija de App—
// no puede atraparlo: la red solo atrapa errores de sus fibras
// descendientes. Con `render`, la función se ejecuta en el render de
// ModuleView, fibra descendiente de la red, y el error sí lo atrapa.
// Verificado con sonda: mapa en línea en el padre se escapa y tumba
// toda la app; el mismo mapa dentro de un componente hijo lo atrapa
// la red. El cascarón (main.tsx) sí usa hijos: App es un componente
// y su render ya es una fibra descendiente de la red del cascarón.
import { Component, type ErrorInfo, type ReactNode } from "react";
import { btnGhost, btnPrimary } from "../lib/uiShared";

type ModuleBoundaryProps = {
  module: string;
  moduleLabel: string;
  variant?: "module" | "shell";
  onGoHome?: () => void;
  // Contenido del módulo como función: se ejecuta dentro de ModuleView
  // (fibra descendiente de la red). Sin esto, un error en el JSX en
  // línea de la rama sería un error del render de App y se escaparía.
  render?: () => ReactNode;
  children?: ReactNode;
};

// Componente mínimo que ejecuta la función del módulo: su render es
// fibra descendiente de la red, así que un error ahí lo atrapa la red.
export function ModuleView({ render }: { render: () => ReactNode }): ReactNode {
  return <>{render()}</>;
}

type ModuleBoundaryState = {
  hasError: boolean;
};

export class ModuleBoundary extends Component<ModuleBoundaryProps, ModuleBoundaryState> {
  state: ModuleBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ModuleBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Registro con el módulo: el fallo no se pierde aunque la pantalla
    // muestre el aviso.
    console.error(`[SyncFinanzas] El módulo ${this.props.module} no se pudo cargar:`, error, info.componentStack);
  }

  private retry = (): void => {
    this.setState({ hasError: false });
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      if (this.props.render) return <ModuleView render={this.props.render} />;
      return this.props.children;
    }
    if (this.props.variant === "shell") {
      return (
        <div className="min-h-screen bg-[var(--bg)] text-[var(--text)] flex flex-col items-center justify-center p-6" role="alert">
          <p className="font-display font-extrabold text-xl">SyncFinanzas</p>
          <p className="font-bold mt-4 text-center">La aplicación no se pudo cargar.</p>
          <p className="text-sm text-[var(--dim)] mt-2 text-center">
            Inténtelo de nuevo. Si el problema continúa, cierre la aplicación y vuelva a abrirla.
          </p>
          <button
            type="button"
            aria-label="Recargar la aplicación"
            className={btnPrimary + " mt-4"}
            onClick={() => window.location.reload()}
          >
            Recargar
          </button>
        </div>
      );
    }
    return (
      <section
        role="alert"
        aria-label={`El módulo ${this.props.moduleLabel} no se pudo cargar`}
        className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 sm:p-5"
      >
        <p className="font-display font-bold text-lg">Este módulo no se pudo cargar.</p>
        <p className="text-sm text-[var(--dim)] mt-1">
          Módulo: {this.props.moduleLabel}. Puede volver a Inicio o intentarlo de nuevo.
        </p>
        <div className="flex gap-2 mt-4">
          <button
            type="button"
            aria-label={`Reintentar cargar el módulo ${this.props.moduleLabel}`}
            className={btnPrimary + " flex-1"}
            onClick={this.retry}
          >
            Reintentar
          </button>
          {this.props.onGoHome && (
            <button
              type="button"
              aria-label="Volver a Inicio"
              className={btnGhost + " flex-1"}
              onClick={this.props.onGoHome}
            >
              Volver a Inicio
            </button>
          )}
        </div>
      </section>
    );
  }
}
