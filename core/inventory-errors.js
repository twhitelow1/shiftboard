// Inventory control's error messages in Spanish (core/inventory.js, server/inventory-routes.js). core/errors.js spreads
// these into its lists; kept here so the inventory add-on stays in its own files.
export const INVENTORY_ERRORS_ES = {
  'A count can’t be in the future': 'Un conteo no puede ser en el futuro',
  'Add at least one product to order': 'Agrega al menos un producto al pedido',
  'Give the vendor a name': 'Ponle nombre al proveedor',
  'Match every line to a product, add it as a new product, or skip it': 'Relaciona cada línea con un producto, agrégala como producto nuevo u omítela',
  'No counted products to save': 'No hay productos contados para guardar',
  'No item sales to import (each row needs an item, a quantity and a date)': 'No hay ventas de artículos para importar (cada fila necesita un artículo, una cantidad y una fecha)',
  'Nothing to receive': 'No hay nada que recibir',
  'Nothing was read from that invoice': 'No se leyó nada de esa factura',
  'Pick a vendor': 'Elige un proveedor',
  'Pick sent, received or canceled': 'Elige enviado, recibido o cancelado',
  'Sales can’t be in the future': 'Las ventas no pueden ser en el futuro',
  'The liquor cost target is a percent from 1 to 100': 'La meta de costo de licor es un porcentaje de 1 a 100',
  'The price alert is a percent from 0 to 100': 'La alerta de precio es un porcentaje de 0 a 100',
  'Who is the vendor? Add the vendor’s name': '¿Quién es el proveedor? Agrega su nombre',
  'Only managers with inventory access can do this': 'Solo los gerentes con acceso al inventario pueden hacer esto',
  'Count not found': 'No se encontró el conteo',
  'Draft invoice not found': 'No se encontró el borrador de factura',
  'Invoice not found': 'No se encontró la factura',
  'Order not found': 'No se encontró el pedido',
  'Vendor not found': 'No se encontró el proveedor',
  'This invoice was already received': 'Esta factura ya se recibió',
  'Pick what to read: an invoice, a count or sales': 'Elige qué leer: una factura, un conteo o ventas',
  'Nothing to read': 'No hay nada que leer',
  'That file is too large. Take the photo again a little farther away, or split the PDF.': 'Ese archivo es demasiado grande. Toma la foto de nuevo un poco más lejos, o divide el PDF.',
  'The AI couldn’t read an invoice in that file. Try a clearer photo.': 'La IA no pudo leer una factura en ese archivo. Prueba con una foto más clara.',
  'File not found': 'No se encontró el archivo',
  'Ask a question': 'Haz una pregunta',
};

export const INVENTORY_ERROR_PATTERNS_ES = [
  [/^Pick a recipe for (.+), or ignore it$/, (m) => `Elige una receta para ${m[1]}, o ignóralo`],
  [/^Invoice (.*) from (.+) was already received on (\S+)$/, (m) => `La factura ${m[1]} de ${m[2]} ya se recibió el ${m[3]}`],
  [/^There’s already a vendor called (.+)$/, (m) => `Ya hay un proveedor llamado ${m[1]}`],
];
