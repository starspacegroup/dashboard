// WMO Weather interpretation codes mapping to conditions and icons
// See: https://open-meteo.com/en/docs#weathervariables
export const WMO_CODES: Record<number, { condition: string; icon: string; description: string; }> = {
  0: { condition: 'clear', icon: '01d', description: 'Clear sky' },
  1: { condition: 'clear', icon: '01d', description: 'Mainly clear' },
  2: { condition: 'clouds', icon: '02d', description: 'Partly cloudy' },
  3: { condition: 'clouds', icon: '03d', description: 'Overcast' },
  45: { condition: 'fog', icon: '50d', description: 'Fog' },
  48: { condition: 'fog', icon: '50d', description: 'Depositing rime fog' },
  51: { condition: 'drizzle', icon: '09d', description: 'Light drizzle' },
  53: { condition: 'drizzle', icon: '09d', description: 'Moderate drizzle' },
  55: { condition: 'drizzle', icon: '09d', description: 'Dense drizzle' },
  56: { condition: 'drizzle', icon: '09d', description: 'Light freezing drizzle' },
  57: { condition: 'drizzle', icon: '09d', description: 'Dense freezing drizzle' },
  61: { condition: 'rain', icon: '10d', description: 'Slight rain' },
  63: { condition: 'rain', icon: '10d', description: 'Moderate rain' },
  65: { condition: 'rain', icon: '10d', description: 'Heavy rain' },
  66: { condition: 'rain', icon: '13d', description: 'Light freezing rain' },
  67: { condition: 'rain', icon: '13d', description: 'Heavy freezing rain' },
  71: { condition: 'snow', icon: '13d', description: 'Slight snow fall' },
  73: { condition: 'snow', icon: '13d', description: 'Moderate snow fall' },
  75: { condition: 'snow', icon: '13d', description: 'Heavy snow fall' },
  77: { condition: 'snow', icon: '13d', description: 'Snow grains' },
  80: { condition: 'rain', icon: '09d', description: 'Slight rain showers' },
  81: { condition: 'rain', icon: '09d', description: 'Moderate rain showers' },
  82: { condition: 'rain', icon: '09d', description: 'Violent rain showers' },
  85: { condition: 'snow', icon: '13d', description: 'Slight snow showers' },
  86: { condition: 'snow', icon: '13d', description: 'Heavy snow showers' },
  95: { condition: 'thunderstorm', icon: '11d', description: 'Thunderstorm' },
  96: { condition: 'thunderstorm', icon: '11d', description: 'Thunderstorm with slight hail' },
  99: { condition: 'thunderstorm', icon: '11d', description: 'Thunderstorm with heavy hail' }
};

// Get weather info from WMO code
export function getWeatherFromWMO(code: number, isNight: boolean = false): { condition: string; icon: string; description: string; } {
  const weather = WMO_CODES[code] || { condition: 'clear', icon: '01d', description: 'Unknown' };
  // Replace 'd' with 'n' for night icons
  const icon = isNight ? weather.icon.replace('d', 'n') : weather.icon;
  return { ...weather, icon };
}

