/**
 * La cuenta del descuento y el formato de la plata, en UN solo lugar. Los usan
 * las giftcards y el descuento en el turno: dos copias de la regla de redondeo
 * terminarían cobrando centavos distintos por el mismo descuento.
 */

/**
 * Lo que queda después de aplicar un descuento, en centavos ENTEROS (la columna
 * `price_cents` es un int). La mitad exacta sube: 0,5 centavo pasa a 1. Todo
 * es aritmética de enteros, sin decimales intermedios que redondeen distinto.
 * Un porcentaje fuera de 0 a 100 se acota: nunca devuelve más que la lista ni
 * menos que 0.
 */
export function precioConDescuento(listaCents: number, descuentoPct: number): number {
  const pct = Math.min(100, Math.max(0, descuentoPct))
  const lista = Math.max(0, Math.round(listaCents))
  return Math.floor((lista * (100 - pct) + 50) / 100)
}

/** Centavos como se dicen: "$70.000", y con coma sólo si hay centavos: "$15.500,50". */
export function pesosTexto(cents: number): string {
  const enteros = Math.floor(cents / 100)
  const resto = cents % 100
  const miles = String(enteros).replace(/\B(?=(\d{3})+(?!\d))/g, ".")
  return "$" + miles + (resto ? "," + String(resto).padStart(2, "0") : "")
}
