# Lumyns - Another World | Roadmap Futuro (Pós-v1)

Este documento registra ideias e sistemas planejados para expansões futuras de **Lumyns - Another World** após o lançamento da versão 1.0. Nenhum dos itens abaixo faz parte do escopo da v1, que é focada na experiência contemplativa base sob céu limpo, alvorecer brumoso, entardecer dourado e noite bioluminescente.

---

## 1. Sistema de Clima Dinâmico (Fora do Escopo da v1)

O principal marco pós-v1 será um sistema climático procedimental e orgânico integrado ao ciclo de horário do dia, à vegetação e ao motor de áudio generativo:

- **Chuva Suave e Superfície da Água:**
  - Partículas de chuva em GPU com inclinação guiada pelo vento do vale (`uWindDir` e `uWindStrength`).
  - Ondulações concêntricas procedimentais na superfície do rio e do lago somadas ao buffer de ondulações (`uRipples`), com espuma costeira sutilmente agitada.
  - Áudio procedimental de chuva caindo sobre folhas, grama, terra úmida e espelho d'água usando filtragem de ruído rosa/marrom e modulação espacial na Web Audio API.
  - Escurecimento orgânico da rugosidade e albedo dos terrenos e pedras molhadas para realçar reflexos especulares sob luz difusa.

- **Céus Nublados e Úmidos com Neblina Densa:**
  - Transições graduais da cobertura de nuvens volumétricas (`clouds.frag.glsl`) para camadas baixas, pesadas e úmidas carregadas pela brisa entre as montanhas.
  - Aumento adaptativo da neblina de vale (`fog.glsl`), reduzindo a visibilidade das cristas mais distantes e acentuando a escala silenciosa dos Colossais emergindo da bruma.

- **Trovões Distantes e Serenos:**
  - Relâmpagos suaves e difusos dentro das camadas altas de nuvens, sem estética de terror ou tempestade agressiva.
  - Trovões graves sintetizados em tempo real (sub-harmônicos filtrados somados a ecos longos no `ValleyConvolverNode`) com atraso físico entre o clarão nas nuvens e a chegada do som pelo vale.

---

## 2. Novos Biomas e Variações Geográficas

- **Pântanos de Raízes Ancestrais e Cânions de Basalto:**
  - Novos parâmetros de geração no `terrainWorker.ts` para vales com florestas alagadas de águas rasas permanentes ou gargantas rochosas mais estreitas com cascatas.
- **Flora Especulativa Sazonal:**
  - Campos de musgos flutuantes e esporos que respondem não apenas à noite, mas também à umidade após períodos de chuva.

---

## 3. Novas Espécies de Colossais e Comportamentos

- **Espécies Adicionais de Megafauna Pacífica:**
  - Criaturas de grande altitude que migram em formações lentas acima das nuvens ou gigantes subterrâneos cujas cristas minerais emergem apenas nas bordas do anfiteatro.
- **Interações Contemplativas Sutis:**
  - Resposta musical harmônica distante quando dois Colossais de espécies diferentes cruzam o mesmo quadrante do vale ao amanhecer ou sob luz lunar.

---

## 4. Ferramentas Avançadas de Contemplação e Fotografia

- **Modo Retrato / Olhar Contemplativo:**
  - Controle suave de distância focal, profundidade de campo cinematográfica sutil e captura de tela em alta resolução sem interface diretamente para o dispositivo do jogador.
- **Diário de Sementes (Seeds):**
  - Registro local opcional das Seeds visitadas com pequenas anotações sobre o horário do dia e os Colossais avistados em cada vale.

---

## 5. Sistema de Mergulho e Encontro Subaquático com Thaumas

Uma expansão planejada para o lago profundo permitirá que o jogador mergulhe abaixo da superfície sem combate nem pressa:

- **Exploração Subaquática Contemplativa:**
  - Nado lento sob a superfície do lago com filtragem azulada/esmeralda de raios de sol atravessando a água, partículas suspensas e flora aquática bioluminescente à noite.
  - Áudio submerso abafado com ressonância grave na Web Audio API, mantendo o clima sereno do vale.
- **Olhar Silencioso de Thaumas Debaixo d'Água:**
  - Enquanto na superfície **Thaumas** (*Espanto*) segue seu trajeto sem encarar o jogador, debaixo d'água ele poderá diminuir lentamente o ritmo de nado quando o jogador se aproximar e virar a cabeça e os barbilhões sensoriais para encarar o jogador em silêncio por alguns segundos antes de retomar sua rota nas profundezas.

---

## 6. Arquitetura Gráfica: WebGL2 (ANGLE Direct3D11) e Futuro WebGPU (DirectX 12)

- **Backend Ativo no Windows (WebGL2 via ANGLE Direct3D11):**
  - Navegadores não invocam APIs nativas C++ DirectX 11/12 diretamente via JavaScript; no Chrome e Edge para Windows, o contexto **WebGL2** executa nativamente sobre **DirectX 11** através da camada **ANGLE (`ANGLE D3D11`)**, exposta em tempo real no campo `rendererBackend` de `window.__lumynsDebug.getState()`.
  - Manter o renderer em WebGL2 preserva integralmente os ~15 shaders GLSL *Kappa* customizados, os reflexos planares oblíquos da água e os raios volumétricos sem regressões visuais.
- **Caminho Opcional Futuro para WebGPU (`DirectX 12` via Dawn):**
  - Uma eventual migração pós-v1 para `WebGPURenderer` (que opera sobre DirectX 12 via Dawn no Windows) exigiria reescrever os shaders GLSL customizados para **TSL (Three Shading Language)** ou **WGSL**, além de validar a paridade visual do recorte oblíquo do plano de reflexão, da neblina atmosférica multicamadas e da pipeline de pós-processamento. Por essa razão, o WebGPU permanece como evolução opcional futura e fora do escopo da v1.
