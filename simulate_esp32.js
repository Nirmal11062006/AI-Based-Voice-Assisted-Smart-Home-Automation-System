const WebSocket = require('ws');
const ws = new WebSocket('ws://localhost:3000/esp32');

ws.on('open', function open() {
  console.log('Connected to server as ESP32');
  // Send dummy sensor data to populate the dashboard
  ws.send(JSON.stringify({
    type: 'sensor_data',
    temperature: 23.5,
    lightLevel: 75,
    pirDetected: true,
    fan: false,
    light: false
  }));
  
  // Keep connection alive
  setInterval(() => {
    ws.ping();
  }, 30000);
});

ws.on('message', function message(data) {
  console.log('received: %s', data);
});

ws.on('close', () => {
    console.log('Disconnected');
});
