<div align="center">

<img src="docs/readme/banner.svg" alt="Lumyns - Another World" width="100%" />

<br />

<a href="https://thesenf3i.github.io/lumys/play/"><b>Jogar agora</b></a>
&nbsp;&nbsp;·&nbsp;&nbsp;
<a href="https://thesenf3i.github.io/lumys/">Site do projeto</a>
&nbsp;&nbsp;·&nbsp;&nbsp;
<a href="https://github.com/theSenf3i/lumys/releases/tag/v1.0.0">Release 1.0.0</a>
&nbsp;&nbsp;·&nbsp;&nbsp;
<a href="RELATORIO_ENTREGA.md">Relatório</a>
&nbsp;&nbsp;·&nbsp;&nbsp;
<a href="ROADMAP_FUTURO.md">Roadmap</a>

<br /><br />

![Versão](https://img.shields.io/badge/vers%C3%A3o-1.0.0-ffb076?style=for-the-badge&labelColor=080d1f)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-49e6d4?style=for-the-badge&labelColor=080d1f&logo=typescript&logoColor=white)
![Three.js](https://img.shields.io/badge/Three.js-WebGL2-ffb076?style=for-the-badge&labelColor=080d1f&logo=threedotjs&logoColor=white)
![Web Audio](https://img.shields.io/badge/%C3%A1udio-100%25%20procedural-49e6d4?style=for-the-badge&labelColor=080d1f)
![Vite](https://img.shields.io/badge/Vite-8-ffb076?style=for-the-badge&labelColor=080d1f&logo=vite&logoColor=white)

</div>

<br />

## Sobre

**Lumyns - Another World** é um simulador de caminhada contemplativo, em primeira pessoa, que roda direto no navegador. Não há pontuação, inimigos nem objetivo. Existe um vale, a luz que muda ao longo do dia e quatro criaturas gigantes que atravessam a paisagem sem pressa.

Tudo é gerado por código: o terreno nasce de uma semente, a estética pictórica vem de shaders próprios e cada som é sintetizado em tempo real. Nenhum arquivo de áudio, nenhuma textura externa.

<br />

<div align="center">

<img src="docs/readme/ciclo.svg" alt="O mesmo vale ao longo do dia: amanhecer, manhã, hora dourada, pôr do sol e noite" width="86%" />

<sub>O mesmo vale em cinco horários. No jogo, o ciclo corre sozinho e pode ser pausado pelo menu.</sub>

</div>

<br />

## Os Colossais

Quatro criaturas pacíficas habitam o mundo. Elas não perseguem nem atacam. Segure `F` ou o botão direito do mouse para focar em uma delas.

<table>
  <tr>
    <td width="25%" valign="top"><b>IslandTurtle</b><br /><sub>A tartaruga-ilha</sub><br /><br />Casco coberto de floresta, pescoço longo e olhar sereno.</td>
    <td width="25%" valign="top"><b>SkyRay</b><br /><sub>A arraia do céu</sub><br /><br />Plana acima das nuvens e projeta uma sombra lenta sobre o vale.</td>
    <td width="25%" valign="top"><b>TallStrider</b><br /><sub>O caminhante alto</sub><br /><br />Pernas finas e altíssimas, atravessando o horizonte em passos calmos.</td>
    <td width="25%" valign="top"><b>DeepLeviathan</b><br /><sub>O leviatã das profundezas</sub><br /><br />Vive nos lagos fundos. Sua voz grave se espalha pela água.</td>
  </tr>
</table>

<br />

## Galeria

<table>
  <tr>
    <td width="50%"><img src="docs/img/turtle_closeup_side.jpg" alt="IslandTurtle de perto" /></td>
    <td width="50%"><img src="docs/img/turtle_gazing_34.jpg" alt="IslandTurtle em três quartos" /></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/img/riverbank.jpg" alt="Margem do rio" /></td>
    <td width="50%"><img src="docs/img/turtle_night_bio.jpg" alt="Noite bioluminescente" /></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/img/sunset.jpg" alt="Pôr do sol" /></td>
    <td width="50%"><img src="docs/img/turtle_distant_zoom.jpg" alt="Foco em um Colossal distante" /></td>
  </tr>
</table>

<br />

## Como jogar

O jeito mais rápido é abrir a versão online: **https://thesenf3i.github.io/lumys/play/**. Use um navegador atual com WebGL2 e, de preferência, fones de ouvido.

| Tecla | Ação |
| :--- | :--- |
| `W` `A` `S` `D` ou setas | Caminhar |
| `Shift` | Passo mais rápido |
| `C` ou `Ctrl` | Caminhada lenta e contemplativa |
| Mouse, arrastar ou `Q` `E` | Olhar ao redor |
| `F` ou botão direito | Foco no Colossal |
| `Esc` ou `M` | Menu: horário, semente, qualidade e volumes |
| `H` | Ocultar toda a interface |

### Sementes

Cada semente gera sempre o mesmo vale. Estas três valem a visita:

| Semente | Paisagem | Link |
| :--- | :--- | :--- |
| `LUMYNS-4821` | Vale amplo com lago profundo ao centro e boa linha de visada para os Colossais | [Entrar](https://thesenf3i.github.io/lumys/play/?seed=LUMYNS-4821) |
| `LUMYNS-7734` | Bacia fluvial sinuosa, margens rasas extensas e florestas densas | [Entrar](https://thesenf3i.github.io/lumys/play/?seed=LUMYNS-7734) |
| `LUMYNS-8192` | Anfiteatro montanhoso com contraste forte no amanhecer e no pôr do sol | [Entrar](https://thesenf3i.github.io/lumys/play/?seed=LUMYNS-8192) |

<br />

## Rodar localmente

Requer Node.js 20 ou superior.

```bash
git clone https://github.com/theSenf3i/lumys.git
cd lumys
npm install

npm run dev        # servidor de desenvolvimento
npm run build      # checagem de tipos e build de produção
npm run preview    # serve o build gerado
```

Parâmetros de URL úteis: `?seed=LUMYNS-4821`, `?quality=high` e `?debugColossals=1`.

<br />

## Por dentro

```mermaid
flowchart LR
  A[main.ts] --> B[Engine]
  B --> C[Mundo]
  B --> D[Colossais]
  B --> E[Jogador]
  B --> F[Áudio]
  B --> G[Interface]
  C --> C1[Terreno em Web Worker]
  C --> C2[Céu, nuvens e água]
  C --> C3[Grama e folhagem]
  D --> D1[IslandTurtle]
  D --> D2[SkyRay]
  D --> D3[TallStrider]
  D --> D4[DeepLeviathan]
  F --> F1[Música generativa]
  F --> F2[Ambiente 3D]
  F --> F3[Passos e vozes]
```

<details>
<summary><b>Estrutura de pastas</b></summary>

<br />

| Pasta | Responsabilidade |
| :--- | :--- |
| `src/core` | Engine, ciclo do dia, sementes, qualidade gráfica e pós-processamento |
| `src/world` | Terreno, céu, nuvens, água, grama e folhagem |
| `src/workers` | Geração do terreno fora da thread principal |
| `src/colossals` | Os quatro Colossais e o diretor que os coordena |
| `src/player` | Câmera em primeira pessoa e foco no Colossal |
| `src/audio` | Síntese 100% procedural com Web Audio API |
| `src/shaders` | Shaders GLSL do céu, terreno, água, nuvens, grama e criaturas |
| `src/ui` | Título, menu translúcido, indicador de carregamento e dicas |
| `docs` | Site do projeto (GitHub Pages) e o build jogável em `docs/play` |

</details>

<details>
<summary><b>Desempenho e testes</b></summary>

<br />

- Entre 70 e 103 FPS medidos em uma GTX 1650, com meta mínima de 65 FPS.
- TypeScript em modo estrito, sem erros de tipo.
- Três passes de auditoria no navegador, encerrados com zero erros de console e de WebGL.
- Fallback completo para quando o navegador não libera o Pointer Lock.

Os detalhes estão no [relatório de entrega](RELATORIO_ENTREGA.md).

</details>

<details>
<summary><b>Se o jogo não abrir</b></summary>

<br />

- Ative a aceleração de hardware nas configurações do navegador.
- Confirme que o navegador suporta WebGL2.
- Se a imagem pesar, mude a qualidade para Alto pelo menu.

</details>

<br />

## Documentos

| Arquivo | Conteúdo |
| :--- | :--- |
| [RELATORIO_ENTREGA.md](RELATORIO_ENTREGA.md) | Arquitetura, controles, sementes e resumo da auditoria |
| [ROADMAP_FUTURO.md](ROADMAP_FUTURO.md) | O que pode vir depois, como o clima dinâmico |
| [DESIGN_BIBLE.md](DESIGN_BIBLE.md) | Direção de arte, paleta e princípios do mundo |

<br />

<div align="center">

<sub>Inspirado pela sensibilidade visual de Kappa: The World of Turtles. Nenhum material de terceiros é usado no jogo.</sub>

<br />

<sub>Lumyns - Another World · versão 1.0.0</sub>

</div>
