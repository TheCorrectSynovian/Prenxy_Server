# Prenxy - Real-Time Service Platform

This is a fully functional demo of the Prenxy platform with real-time cross-device capabilities.

## Features
- **Unified Server**: Runs on Node.js with Express and Socket.io.
- **Real-Time Ringing**: When a customer books a service, the partner's device (phone) rings instantly.
- **Cross-Device**: Use your computer as the Customer and your phone as the Partner.
- **Brand Defined Services**: Partners can only register for approved service categories.

## How to Run

1. **Start the Server**:
   Open a terminal in this folder and run:
   ```bash
   node server.js
   ```

2. **Connect on Computer (Customer)**:
   Open your browser to: [http://localhost:8000](http://localhost:8000)
   - Login as **Customer**.
   - You will see the list of services.

3. **Connect on Phone (Partner)**:
   - Ensure your phone is on the **same Wi-Fi** as your computer.
   - Open your phone's browser to: **http://10.83.102.183:8000**
   - Login as **Partner**.
   - Register a service (e.g., "My Phone Barber").
   - **Keep the screen open.** You are now "Online".

4. **Test the "Ring"**:
   - On your computer, refresh the list. You should see "My Phone Barber".
   - Click **Book Now**.
   - Watch your phone! It should show a modal and play a sound.
