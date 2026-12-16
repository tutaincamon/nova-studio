// Marca de demostración: «Faro Barber Club», una barbería INVENTADA.
// Es el ÚNICO sitio donde vive esta marca. `node scripts/build-brand.js demo <dir>`
// copia la app, aplica `replace` a todos los archivos de texto y escribe
// `config` en api/_lib/brand.json. Para otra barbería: copia esta carpeta.
//
// Imágenes: van en brands/demo/assets/ (ver README). Los nombres de archivo
// también pasan por `replace` (airam.jpg → ruben.jpg).

const SALON_NOTA = "mismo horario que el de la app (no se toca)";

export default {
  slug: "faro",
  name: "Faro Barber Club",
  short: "FARO",

  // Se aplica en ORDEN, de lo más específico a lo más general. [regex|texto, sustitución].
  replace: [
    // Fuentes externas desactivadas (la demo no hace peticiones a ningún dominio externo).
    [/"https:\/\/www\.novasupply\.es\/oferta\.js"/g, '"off"'],
    [/"https:\/\/www\.novasupply\.es\/"/g, '""'],
    // Direcciones y contacto.
    [/https:\/\/booksy\.com\/es-es\/9802_nova-studio_barberia_69860_balos/g, "https://booksy.com/es-es"],
    [/https:\/\/maps\.google\.com\/\?q=Av\.\+del\+Atl%C3%A1ntico\+317,\+35110\+Vecindario,\+Las\+Palmas/g, "https://maps.google.com/?q=Telde,+Gran+Canaria"],
    [/https:\/\/maps\.google\.com\/\?q=NOVA\+Studio\+Vecindario/g, "https://maps.google.com/?q=Faro+Barber+Club+Telde"],
    [/https:\/\/www\.instagram\.com\/novastudio\.gc\//g, "https://www.instagram.com/"],
    [/novastudioworld@gmail\.com/g, "hola@farobarber.example"],
    [/(?:www\.)?novasupply\.es/g, "supply.farobarber.example"],
    [/nova\.appflu\.es/g, "demo.appflu.es"],
    [/658 356 428/g, "600 000 000"],
    [/34658356428/g, "34600000000"],
    [/54172828P/g, "B00000000"],
    [/27\.8398143/g, "28.0049"],
    [/-15\.441367/g, "-15.4189"],
    [/Av\. del Atlántico,? 317/g, "C/ Alisio, 12"],
    [/\b35110\b/g, "35200"],
    [/Vecindario/g, "Telde"],
    // Personas (primero las más largas).
    [/Rubén Marrero/g, "Rubén Quintana"],
    [/Airam Jesús Matas Marrero/g, "Rubén Castellano"],
    [/Airam Marrero/g, "Rubén Castellano"],
    [/AIRAM/g, "RUBEN"],
    [/Airam/g, "Rubén"],
    [/airam/g, "ruben"],
    [/EHEDEY/g, "DAILOS"],
    [/Ehedey/g, "Dailos"],
    [/ehedey/g, "dailos"],
    [/(?<![A-Za-z])NOA\b/g, "NAYRA"],
    [/\bNoah?\b/g, "Nayra"],
    [/\bnoa\b/g, "nayra"],
    // Ligas: Supernova → Cosmos (antes que el «nova» general; ids y clases incluidos).
    [/SUPERNOVA/g, "COSMOS"],
    [/Supernova/g, "Cosmos"],
    [/supernova/g, "cosmos"],
    // Nombre del negocio y la tienda.
    [/NOVA Studio/g, "Faro Barber Club"],
    [/NOVA STUDIO/g, "FARO BARBER CLUB"],
    [/NOVA Supply/g, "Faro Supply"],
    // Caché del service worker.
    [/nova-v46/g, "faro-demo-v1"],
    // General, respetando mayúsculas. «renovación» y «novalidate» no se tocan.
    [/NOVA/g, "FARO"],
    [/Nova/g, "Faro"],
    [/(?<!re)nova(?!lidate)/g, "faro"],
  ],

  // Lo que no es un simple texto. Se mezcla sobre config.js (ya con `replace` aplicado).
  config: {
    BUSINESS: {
      geo: { lat: 28.0049, lng: -15.4189 },
      holder: "Faro Barber Club S.L. (empresa ficticia de demostración)",
      nif: "B00000000",
      phone: "600 000 000",
      whatsapp: "34600000000",
      tagline: "Barbería en Telde",
      street: "C/ Alisio, 12",
      city: "35200 Telde · Gran Canaria",
      maps: "https://maps.google.com/?q=Telde,+Gran+Canaria",
      email: "hola@farobarber.example",
      instagram: "https://www.instagram.com/",
      rating: { score: "4,9", count: 128, source: "Google", url: "https://maps.google.com/?q=Telde,+Gran+Canaria" },
      booksy: "https://booksy.com/es-es",
    },
    SERVICES: [
      { id: "corte", price: 14, desc: "Asesoramiento, tijera y degradados con transiciones suaves." },
      { id: "corte-barba", price: 18, desc: "Tu corte más el diseño y perfilado de la barba, con limpieza del cuello." },
      { id: "privado", price: 34, providers: ["ruben"], desc: "Con Rubén, más tiempo de asesoramiento y de detalle." },
    ],
    // `hours` no se pone: es el horario del salón (${SALON_NOTA}).
    PROVIDERS: [
      { id: "ruben", name: "Rubén Castellano", role: "Barbero · Fundador", image: "/assets/ruben.jpg", owner: true },
      { id: "dailos", name: "Dailos", role: "Barbero", image: "/assets/dailos.jpg" },
      { id: "nayra", name: "Nayra", role: "Barbera", image: "/assets/nayra.jpg" },
    ],
    COMMISSION: { dailos: 40, nayra: 40 },
    SHOP: { name: "Faro Supply", url: "https://supply.farobarber.example", label: "supply.farobarber.example" },
    MEMBERSHIP: { plans: [{ id: "club-faro", name: "Club FARO", price: 28, cuts: 2 }] },
    // Catálogo de ropa ficticio (fotos en brands/demo/assets/supply/).
    supplySeed: [
      { id: "camiseta-negra", nombre: "Camiseta", variante: "Negra", color: "negro", precio: 25, estado: "disponible", tallas: ["M", "L", "XL"], foto: "camiseta-negra.jpg" },
      { id: "camiseta-arena", nombre: "Camiseta", variante: "Arena", color: "arena", precio: 25, estado: "disponible", tallas: ["M", "L", "XL"], foto: "camiseta-arena.jpg" },
      { id: "sudadera", nombre: "Sudadera", variante: "Gris", color: "gris", precio: 42, estado: "disponible", tallas: ["M", "L", "XL"], foto: "sudadera-gris.jpg" },
      { id: "gorra", nombre: "Gorra", variante: "Negra", color: "negro", precio: null, estado: "proximamente", tallas: ["Única"], foto: "gorra-negra.jpg" },
    ],
  },
};
