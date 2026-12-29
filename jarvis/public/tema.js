// Aplica o tema salvo antes de desenhar a página (evita piscar com a cor errada).
try { document.documentElement.dataset.tema = localStorage.getItem("jarvis.tema") || "azul"; } catch {}
